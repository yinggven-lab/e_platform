import {Component} from 'react';
import {Link,useSearchParams} from 'react-router';
import Monitor from './Monitor.jsx';
import Reviews from './Reviews.jsx';
import Improvements from './Improvements.jsx';
import RepairTracking from './RepairTracking.jsx';
import './ops.css';

const tabs=[
  ['runs','运行监测'],['feedback','反馈记录'],['annotations','数据标注'],
  ['repairs','修复跟踪'],['improvements','改进建议'],['history','改进记录'],
];

// A failure inside a section leaves navigation and other operations available.
class SectionBoundary extends Component {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){
    if(this.state.failed)return <div role="alert" className="admin-card ops-error">这个区域暂时无法显示。 <button onClick={()=>this.setState({failed:false})}>重试</button></div>;
    return this.props.children;
  }
}

export default function OpsPage(){
  const [params]=useSearchParams();
  const tab=tabs.some(([id])=>id===params.get('tab'))?params.get('tab'):'runs';
  const runId=params.get('runId')||'',annotationId=params.get('annotationId')||'';
  return <div className="ops-center">
    <header className="admin-heading"><div><h1>运营中心</h1><p>从用户点踩的原问答开始，标注问题、沉淀评测用例，跟踪修复和回归结果。</p></div></header>
    <nav className="ops-nav" aria-label="运营中心栏目">{tabs.map(([id,label])=><Link key={id} aria-current={tab===id?'page':undefined} to={id==='runs'?'/ops':'/ops?tab='+id}>{label}</Link>)}</nav>
    <SectionBoundary key={tab+runId+annotationId+(params.get('requestId')||'')}>
      {tab==='runs'?<Monitor/>:tab==='repairs'?<RepairTracking/>:tab==='feedback'||tab==='annotations'?<Reviews kind={tab} runId={runId}/>:<Improvements history={tab==='history'}/>}
    </SectionBoundary>
  </div>;
}
