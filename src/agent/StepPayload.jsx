export function Payload({title,value}) {
  return <div className="step-payload"><h4>{title}</h4>
    {value?.withheld ? <p>候选回复内容受保护，运行记录只保留摘要。</p>
      :value==null ? <p>这一步没有保存{title}。</p>
      :<pre tabIndex={0} aria-label={title+'内容'}>{typeof value==='string'?value:JSON.stringify(value,null,2)}</pre>}
  </div>;
}

export function StepInputOutput({step}) {
  return <div className="io-pair step-io">
    <Payload title="输入" value={step.input}/><Payload title="输出" value={step.output}/>
  </div>;
}
