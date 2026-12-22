import React from 'react';
import { SemanticTone } from '../../design/semantic';

interface Props {
  tone: SemanticTone;
  text?: string;
  variant?: 'soft' | 'dot' | 'plain';
  icon?: React.ReactNode;
  title?: string;
  className?: string;
}

/**
 * 统一语义徽章：低饱和柔和微底色或状态圆点风，彻底终结“彩虹大药丸”
 */
export const SemanticBadge: React.FC<Props> = ({
  tone,
  text,
  variant = 'soft',
  icon,
  title,
  className = '',
}) => {
  const display = text ?? tone.label;

  if (variant === 'dot') {
    return (
      <span
        title={title || display}
        className={`inline-flex items-center gap-1.5 text-[12px] font-medium ${tone.textClass} ${className}`}
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dotClass}`} />
        <span className="truncate">{display}</span>
      </span>
    );
  }

  if (variant === 'plain') {
    return (
      <span
        title={title || display}
        className={`inline-flex items-center gap-1 text-[12px] font-medium ${tone.textClass} ${className}`}
      >
        {icon}
        <span className="truncate">{display}</span>
      </span>
    );
  }

  return (
    <span
      title={title || display}
      className={`inline-flex items-center gap-1 px-2 py-[2px] rounded-md border text-[11.5px] leading-[1.35] font-medium whitespace-nowrap ${tone.pillClass} ${className}`}
    >
      {icon ?? <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dotClass}`} />}
      <span className="truncate max-w-[220px]">{display}</span>
    </span>
  );
};
