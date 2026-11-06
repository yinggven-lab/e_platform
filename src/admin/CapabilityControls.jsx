import { useId, useRef, useState } from 'react';
import { Funnel } from 'lucide-react';

export function EnabledDot({ enabled }) {
  const label = enabled ? '已启用' : '已停用';
  return <span className={'enabled-dot' + (enabled ? ' is-enabled' : '')} role="img" aria-label={label} title={label}/>;
}

export function EnabledSwitch({ enabled, onChange, disabled, label, hint }) {
  return <div className="capability-toggle"><span>启用</span>
    <button type="button" role="switch" className="capability-switch" aria-label={label} aria-checked={enabled}
      disabled={disabled} title={hint} onClick={() => onChange(!enabled)}><span aria-hidden="true"/></button>
  </div>;
}

const filters = [['all', '全部'], ['enabled', '启用'], ['disabled', '停用']];
export function EnabledFilter({ value, onChange, disabled }) {
  const id = useId(), trigger = useRef(null), panel = useRef(null);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const label = filters.find(([key]) => key === value)[1];
  return <>
    <button type="button" ref={trigger} className={'capability-filter-button' + (value !== 'all' ? ' is-filtered' : '')}
      disabled={disabled} aria-label="筛选启用状态" title={'筛选：' + label} popoverTarget={id}
      onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setPosition({ top: rect.bottom + 8, left: Math.max(8, Math.min(rect.left, window.innerWidth - 196)) }); }}>
      <Funnel size={16} aria-hidden="true"/>
    </button>
    <div id={id} ref={panel} popover="auto" className="capability-filter-popover" style={position}>
      <fieldset><legend>启用状态</legend>{filters.map(([key, name]) => <label key={key}>
        <input type="radio" name={id} value={key} checked={value === key} onChange={() => { onChange(key); panel.current.hidePopover(); trigger.current.focus(); }}/>{name}
      </label>)}</fieldset>
    </div>
  </>;
}
