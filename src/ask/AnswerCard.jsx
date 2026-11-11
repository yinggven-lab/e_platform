import SupplyRiskCard from './SupplyRiskCard.jsx';
import RowResults from './RowResults.jsx';
import AnswerEvidence from './AnswerEvidence.jsx';
import {answerSections, hasEvidence} from './answer-display.js';

function BusinessDetails({ answer, onOpen }) {
  const links = (answer.operation?.links || []).filter(l => l.selection.kind === 'dashboard');
  return <>
    {answer.riskCards?.map(card => <SupplyRiskCard key={card.id} card={card}/>)}
    {answer.rowsPurpose !== 'evidence' && <RowResults answer={answer}/>}
    {!!links.length && onOpen && <div className="answer-links">{links.map(link =>
      <button key={link.label} onClick={() => onOpen(link.selection, answer.operation.asOf.slice(0,10))}>{link.label} ↗</button>
    )}</div>}
    {answerSections(answer).map((detail,i) => detail.answer && <BusinessDetails key={i} answer={detail.answer} onOpen={onOpen}/>)}
  </>;
}

export default function AnswerCard({ answer, onAsk, onOpen, disabled }) {
  const suggestions = (answer.suggestions || []).filter(s => s.context?.followUp);
  return <div className="ask-answer">
    <BusinessDetails answer={answer} onOpen={onOpen}/>
    {!!answer.choices?.length && <div className="ask-choices">{answer.choices.map(choice =>
      <button key={choice.label} disabled={disabled} onClick={() => onAsk(choice.question,Object.hasOwn(choice,'context')?choice.context:answer.context)}>{choice.label}</button>
    )}</div>}
    {!!hasEvidence(answer) && <AnswerEvidence answer={answer}/>}
    {!!suggestions.length && <div className="message-followups" role="group" aria-label="继续了解">{suggestions.map(s =>
      <button key={s.direction} disabled={disabled} title={s.question} onClick={() => onAsk(s.question,s.context)}>{s.label}</button>
    )}</div>}
  </div>;
}
