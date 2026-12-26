import { CalendarEventItem } from '../shared/types';
import { parseLocalDateTimeMs } from '../shared/constants';
import { RadarDatabase } from './storage/db';

export interface DueReminderPayload {
  reminderKey: string;
  announcementId: string;
  eventType: CalendarEventItem['eventType'];
  title: string;
  body: string;
  dateTime: string;
}

interface ReminderRule {
  eventType: CalendarEventItem['eventType'];
  leadMinutes: number;
  windowMinutes: number;
  titlePrefix: string;
  bodyBuilder: (ev: CalendarEventItem) => string;
}

const REMINDER_RULES: ReminderRule[] = [
  {
    eventType: 'reg_end',
    leadMinutes: 6 * 60,
    windowMinutes: 6 * 60,
    titlePrefix: '报名仅剩不到 6 小时',
    bodyBuilder: (ev) => `紧急提醒！【${ev.city}】${ev.title.slice(0, 30)} 将于 ${ev.dateTime} 截止，点击直达！`,
  },
  {
    eventType: 'reg_end',
    leadMinutes: 24 * 60,
    windowMinutes: 24 * 60,
    titlePrefix: '报名明天截止',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 将于 ${ev.dateTime} 截止报名，请及时提交！`,
  },
  {
    eventType: 'pay_end',
    leadMinutes: 12 * 60,
    windowMinutes: 12 * 60,
    titlePrefix: '缴费即将截止',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 缴费截止时间 ${ev.dateTime}，别忘确认缴费成功！`,
  },
  {
    eventType: 'admit_card',
    leadMinutes: 0,
    windowMinutes: 15 * 60,
    titlePrefix: '今日开放打印准考证',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 准考证打印日期：${ev.dateTime}，建议提前下载备份。`,
  },
  {
    eventType: 'written_exam',
    leadMinutes: 2 * 60,
    windowMinutes: 2 * 60,
    titlePrefix: '笔试即将开考',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 笔试时间 ${ev.dateTime}，祝考试顺利！`,
  },
  {
    eventType: 'written_exam',
    leadMinutes: 24 * 60,
    windowMinutes: 24 * 60,
    titlePrefix: '明天参加笔试提醒',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 笔试时间 ${ev.dateTime}，记得带好身份证与准考证！`,
  },
  {
    eventType: 'interview',
    leadMinutes: 24 * 60,
    windowMinutes: 24 * 60,
    titlePrefix: '明天参加面试提醒',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 面试时间 ${ev.dateTime}，请核对资格复审材料。`,
  },
];

const APPLIED_OR_LATER_STAGES = new Set(['applied_review', 'wait_payment', 'paid_exam', 'written_done', 'interview']);
const POST_PAYMENT_STAGES = new Set(['paid_exam', 'written_done', 'interview']);
const POST_WRITTEN_STAGES = new Set(['written_done', 'interview']);

function parseReminderTargetMs(ev: CalendarEventItem): number | null {
  // 纯日期（YYYY-MM-DD）的准考证打印/笔试/面试按早 09:00 算（避免按 23:59:59 导致次日或深夜/考后才弹窗）
  if (ev.eventType === 'admit_card' || ev.eventType === 'written_exam' || ev.eventType === 'interview') {
    return parseLocalDateTimeMs(ev.dateTime, { hour: 9, minute: 0, second: 0 });
  }
  return parseLocalDateTimeMs(ev.dateTime, { hour: 23, minute: 59, second: 59 });
}

/**
 * 本地持久化日程提醒引擎（M04）
 * - 覆盖报名截止(24h/6h)、缴费截止(12h)、准考证打印当日、笔试(前1天/考前2h)、面试(前1天)
 * - 按 (announcementId, eventType, dateTime, leadMinutes) 去重，修改该事件时间后自动重新生效，修改无关备注不重复打扰
 */
export class ReminderService {
  constructor(
    private readonly db: RadarDatabase,
    private readonly onNotify: (payload: DueReminderPayload) => void
  ) {}

  /**
   * 扫描全部关注/已报名日程，返回并触发本次到期且未去重的提醒
   */
  checkAndNotify(now: Date = new Date()): DueReminderPayload[] {
    const settings = this.db.getSettings();
    if (!settings.notifyOnUrgentOrNew) return [];

    const events = this.db.getCalendarEvents();
    const nowMs = now.getTime();
    const fired: DueReminderPayload[] = [];

    for (const ev of events) {
      // 仅对“已收藏”或“有明确报考进度”的公告推送桌面日程提醒，避免打扰
      if (!ev.isBookmarked && !ev.stage) continue;
      if (ev.stage === 'dropped' || ev.stage === 'rejected') continue;
      // 已提交报名不再提醒报名截止；已缴费及之后不再提醒缴费截止；已笔试及之后不再提醒准考证与笔试
      if (ev.stage && APPLIED_OR_LATER_STAGES.has(ev.stage) && ev.eventType === 'reg_end') {
        continue;
      }
      if (ev.stage && POST_PAYMENT_STAGES.has(ev.stage) && ev.eventType === 'pay_end') {
        continue;
      }
      if (
        ev.stage &&
        POST_WRITTEN_STAGES.has(ev.stage) &&
        (ev.eventType === 'admit_card' || ev.eventType === 'written_exam')
      ) {
        continue;
      }

      const targetMs = parseReminderTargetMs(ev);
      if (targetMs === null) continue;

      const matchingRules = REMINDER_RULES.filter((r) => r.eventType === ev.eventType).sort(
        (a, b) => a.leadMinutes - b.leadMinutes
      );

      let firedForThisEvent = false;
      for (const rule of matchingRules) {
        const triggerAtMs = targetMs - rule.leadMinutes * 60 * 1000;
        // 截止/开考类提醒在 [triggerAtMs, targetMs] 整个有效期内唤醒电脑都能补弹（不再因 90 分钟窄窗口永久漏报）
        // 准考证当日提醒覆盖 triggerAtMs 至当日 23:59:59
        const admitEndMs =
          rule.leadMinutes === 0
            ? parseLocalDateTimeMs(ev.dateYmd, { hour: 23, minute: 59, second: 59 }) ??
              triggerAtMs + rule.windowMinutes * 60 * 1000
            : targetMs;
        const windowEndMs = rule.leadMinutes === 0 ? Math.max(triggerAtMs, admitEndMs) : targetMs;

        if (nowMs >= triggerAtMs && nowMs <= windowEndMs) {
          const reminderKey = `${ev.announcementId}:${ev.eventType}:${ev.dateTime}:lead${rule.leadMinutes}`;
          if (this.db.hasReminderFired(reminderKey)) {
            firedForThisEvent = true;
            continue;
          }
          // 同一次扫描中，若更紧迫档位（如 6h / 2h）已命中，跳过更宽档位（如 24h）避免连弹两条重复窗
          if (firedForThisEvent) {
            this.db.recordReminderFired(reminderKey, ev.announcementId, ev.eventType);
            continue;
          }

          const payload: DueReminderPayload = {
            reminderKey,
            announcementId: ev.announcementId,
            eventType: ev.eventType,
            title: `齐鲁编制雷达 · ${rule.titlePrefix}`,
            body: rule.bodyBuilder(ev),
            dateTime: ev.dateTime,
          };
          this.db.recordReminderFired(reminderKey, ev.announcementId, ev.eventType);
          fired.push(payload);
          firedForThisEvent = true;
          try {
            this.onNotify(payload);
          } catch {
            // ignore notification error on headless environments
          }
        }
      }
    }

    return fired;
  }
}
