import { Check, Clock3, Package, Truck } from 'lucide-react';

export default function OrderCard({ card }) {
  return (
    <section className={`order-card ${card.tone}`} aria-label={`订单 ${card.orderNo} 履约进度`}>
      <div className="order-card-heading">
        <div className="order-card-title"><span className="order-icon"><Package size={16} /></span><div><span className="order-caption">订单履约进度</span><strong>{card.orderNo}</strong></div></div>
        <span className="order-status">{card.status}</span>
      </div>
      <ol className="progress-track">
        {card.steps.map((step, index) => (
          <li key={index} className={`progress-step ${step.state}`} aria-current={step.state === 'current' ? 'step' : undefined}>
            <span className="step-dot" aria-hidden="true">{step.state === 'complete' ? <Check size={12} /> : step.state === 'current' ? <span /> : null}</span>
            <span className="step-label">{step.label}</span>
            <span className="sr-only">{step.state === 'complete' ? '，已完成' : step.state === 'current' ? '，当前进度' : '，尚无完成记录'}</span>
            {step.time && <time>{step.time}</time>}
          </li>
        ))}
      </ol>
      <div className="order-details">
        <span>{card.items.map(item => `${item.name}${item.quantity === null ? '' : ` × ${item.quantity}${item.unit}`}`).join(' · ')}</span>
        {card.warehouses.length > 0 && <span className="order-warehouse"><Truck size={12} />{card.warehouses.join(' / ')}</span>}
      </div>
      {card.note && <div className="order-note"><Clock3 size={13} /><span>{card.note}</span></div>}
    </section>
  );
}
