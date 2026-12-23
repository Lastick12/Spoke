import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ChevronDown,Check} from 'lucide-react';

export function DevicePicker({kind,current,choose}:{
  kind:'audioinput'|'audiooutput';current:string;choose:(id:string)=>void
}){
  const [list,setList]=useState<MediaDeviceInfo[]|null>(null);
  const [shiftX,setShiftX]=useState(0);
  const ref=useRef<HTMLDivElement>(null);
  const popRef=useRef<HTMLDivElement>(null);
  const label=kind==='audioinput'?'Микрофон':'Устройство вывода';
  useEffect(()=>{
    if(!list)return;
    const outside=(e:PointerEvent)=>{if(!ref.current?.contains(e.target as Node))setList(null)};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')setList(null)};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)};
  },[list]);
  useLayoutEffect(()=>{
    if(!list||!popRef.current){setShiftX(0);return}
    const r=popRef.current.getBoundingClientRect();
    let dx=0;
    if(r.right>window.innerWidth-8)dx=window.innerWidth-8-r.right;
    if(r.left+dx<8)dx+=8-(r.left+dx);
    setShiftX(dx);
  },[list]);
  return <div ref={ref} className="device-picker">
    <button type="button" className="device-arrow" aria-label={label} data-tip={label} aria-expanded={!!list} onClick={async()=>{
      if(list)return setList(null);
      const devices=await navigator.mediaDevices.enumerateDevices().catch(()=>[]);
      setList(devices.filter(d=>d.kind===kind&&d.deviceId&&d.deviceId!=='default'));
    }}><ChevronDown size={13}/></button>
    {list&&<div ref={popRef} className="device-list" style={shiftX?{transform:`translateX(${shiftX}px)`}:undefined}><strong>{label}</strong>
      {[{deviceId:'default',label:'По умолчанию'},...list].map((d,i)=>
        <button type="button" key={d.deviceId} className={current===d.deviceId?'active':''} onClick={()=>{choose(d.deviceId);setList(null)}}>
          <span className="device-check">{current===d.deviceId&&<Check size={14}/>}</span>
          <span className="device-label">{d.label||label+' '+i}</span>
        </button>)}
    </div>}
  </div>
}
