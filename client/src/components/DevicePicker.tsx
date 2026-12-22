import {useEffect,useRef,useState} from 'react';
import {ChevronDown,Check} from 'lucide-react';

export function DevicePicker({kind,current,choose}:{
  kind:'audioinput'|'audiooutput';current:string;choose:(id:string)=>void
}){
  const [list,setList]=useState<MediaDeviceInfo[]|null>(null);
  const ref=useRef<HTMLDivElement>(null);
  const label=kind==='audioinput'?'Микрофон':'Устройство вывода';
  useEffect(()=>{
    if(!list)return;
    const outside=(e:PointerEvent)=>{if(!ref.current?.contains(e.target as Node))setList(null)};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')setList(null)};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)};
  },[list]);
  return <div ref={ref} className="device-picker">
    <button className="device-arrow" title={label} aria-expanded={!!list} onClick={async()=>{
      if(list)return setList(null);
      const devices=await navigator.mediaDevices.enumerateDevices().catch(()=>[]);
      setList(devices.filter(d=>d.kind===kind&&d.deviceId&&d.deviceId!=='default'));
    }}><ChevronDown size={13}/></button>
    {list&&<div className="device-list"><strong>{label}</strong>
      {[{deviceId:'default',label:'По умолчанию'},...list].map((d,i)=>
        <button key={d.deviceId} onClick={()=>{choose(d.deviceId);setList(null)}}>
          {d.label||label+' '+i}{current===d.deviceId&&<Check size={14}/>}
        </button>)}
    </div>}
  </div>
}
