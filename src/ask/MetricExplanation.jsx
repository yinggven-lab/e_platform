import { BookOpen } from 'lucide-react';

export default function MetricExplanation({ definitions = [], rules = [], open = false }) {
  if (!definitions.length && !rules.length) return null;
  return <details className="ask-details" open={open || undefined}><summary><BookOpen size={13} />指标口径与判断规则</summary>
    {definitions.map(d => <section className="ask-definition" key={d.id} aria-label={`${d.label}口径`}>
      <h4>{d.label}</h4>
      {[d.formula, ...(d.formulas || [])].map(formula => <div className="ask-definition-row formula" key={formula}><span className="ask-explanation-tag">公式</span><strong>{formula}</strong></div>)}
      {d.values.map(value => <div className="ask-definition-row" key={value.label}><span className="ask-explanation-tag">{value.label}</span><p>{value.text}</p></div>)}
      {d.notes.length > 0 && <div className="ask-definition-row note"><span className="ask-explanation-tag">适用边界</span><div>{d.notes.map(note => <p key={note}>{note}</p>)}</div></div>}
    </section>)}
    {rules.length > 0 && <section className="ask-definition" aria-label="判断规则"><h4>判断规则</h4>{rules.map(rule => <div key={rule.id} className="ask-definition-row"><span className="ask-explanation-tag">{rule.label}</span><p>{rule.text}</p></div>)}<p className="ask-rule-note">以上为当前业务规则。</p></section>}
  </details>;
}
