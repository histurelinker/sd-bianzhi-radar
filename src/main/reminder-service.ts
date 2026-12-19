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
    leadMinutes: 24 * 60,
    windowMinutes: 90,
    titlePrefix: '报名明天截止',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 将于 ${ev.dateTime} 截止报名，请及时提交！`,
  },
  {
    eventType: 'reg_end',
    leadMinutes: 6 * 60,
    windowMinutes: 90,
    titlePrefix: '报名仅剩不到 6 小时',
    bodyBuilder: (ev) => `紧急提醒！【${ev.city}】${ev.title.slice(0, 30)} 将于 ${ev.dateTime} 截止，点击直达！`,
  },
  {
    eventType: 'pay_end',
    leadMinutes: 12 * 60,
    windowMinutes: 90,
    titlePrefix: '缴费即将截止',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 缴费截止时间 ${ev.dateTime}，别忘确认缴费成功！`,
  },
  {
    eventType: 'admit_card',
    leadMinutes: 0,
    windowMinutes: 12 * 60,
    titlePrefix: '今日开放打印准考证',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 准考证打印日期：${ev.dateTime}，建议提前下载备份。`,
  },
  {
    eventType: 'written_exam',
    leadMinutes: 24 * 60,
    windowMinutes: 120,
    titlePrefix: '明天参加笔试提醒',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 笔试时间 ${ev.dateTime}，记得带好身份证与准考证！`,
  },
  {
    eventType: 'written_exam',
    leadMinutes: 2 * 60,
    windowMinutes: 90,
    titlePrefix: '笔试即将开考',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 笔试时间 ${ev.dateTime}，祝考试顺利！`,
  },
  {
    eventType: 'interview',
    leadMinutes: 24 * 60,
    windowMinutes: 120,
    titlePrefix: '明天参加面试提醒',
    bodyBuilder: (ev) => `【${ev.city}】${ev.title.slice(0, 32)} 面试时间 ${ev.dateTime}，请核对资格复审材料。`,
  },
];

/**
 * 本地持久化日程提醒引擎（M04）
 * - 覆盖报名截止(24h/6h)、缴费截止(12h)、准考证打印当日、笔试(前1天/考前2h)、面试(前1天)
 * - 按 (announcementId, eventType, dateTime, leadMinutes, scheduleRevision) 去重，修改日程后自动重新生效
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
    const trackerMap = new Map(this.db.listApplicationTrackers().map((t) => [t.announcementId, t]));
    const nowMs = now.getTime();
    const fired: DueReminderPayload[] = [];

    for (const ev of events) {
      // 仅对“已收藏”或“有明确报考进度”的公告推送桌面日程提醒，避免打扰
      if (!ev.isBookmarked && !ev.stage) continue;
      if (ev.stage === 'dropped' || ev.stage === 'rejected') continue;

      const targetMs = parseLocalDateTimeMs(ev.dateTime);
      if (targetMs === null) continue;

      const rev = trackerMap.get(ev.announcementId)?.manualSchedule?.scheduleRevision || 0;

      for (const rule of REMINDER_RULES) {
        if (rule.eventType !== ev.eventType) continue;
        const triggerAtMs = targetMs - rule.leadMinutes * 60 * 1000;
        // 落在触发窗口 [triggerAtMs, min(targetMs, triggerAtMs + window)] 内才提醒（已过期的不再补弹）
        const windowEndMs =
          rule.leadMinutes === 0
            ? triggerAtMs + rule.windowMinutes * 60 * 1000
            : Math.min(targetMs, triggerAtMs + rule.windowMinutes * 60 * 1000);

        if (nowMs >= triggerAtMs && nowMs <= windowEndMs) {
          const reminderKey = `${ev.announcementId}:${ev.eventType}:${ev.dateTime}:lead${rule.leadMinutes}:r${rev}`;
          if (this.db.hasReminderFired(reminderKey)) continue;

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
