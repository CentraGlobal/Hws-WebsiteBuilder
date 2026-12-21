import {useEffect,useRef,useState} from 'react';
import {basicSetup} from 'codemirror';
import {Compartment,EditorState} from '@codemirror/state';
import {EditorView,keymap} from '@codemirror/view';
import {openSearchPanel} from '@codemirror/search';
import {oneDark} from '@codemirror/theme-one-dark';
import {javascript} from '@codemirror/lang-javascript';
import {css} from '@codemirror/lang-css';
import {html} from '@codemirror/lang-html';
import {json} from '@codemirror/lang-json';
import {markdown} from '@codemirror/lang-markdown';
import {Check,Save,Search,WrapText} from 'lucide-react';
import type {AutomationFile} from '../site/automation';
import type {automationApi} from './api';

function language(path:string) {
  if(/\.[cm]?[jt]sx?$/i.test(path))return javascript({jsx:/x$/i.test(path),typescript:/\.([cm]?ts)x?$/i.test(path)});
  if(/\.css$/i.test(path))return css();
  if(/\.(html?|svg)$/i.test(path))return html();
  if(/\.json$/i.test(path))return json();
  if(/\.md$/i.test(path))return markdown();
  return [];
}

export default function AgentCode({api,file,locked,revision,onSaved,onDirty}:{
  api:ReturnType<typeof automationApi>;file:AutomationFile;locked:boolean;revision?:number;
  onSaved:()=>void;onDirty:(dirty:boolean)=>void;
}) {
  const host=useRef<HTMLDivElement>(null),view=useRef<EditorView|null>(null);
  const [base,setBase]=useState(file),[text,setText]=useState(file.text);
  const [saving,setSaving]=useState(false),[error,setError]=useState('');
  const [access]=useState(()=>new Compartment());
  const [wrapping]=useState(()=>new Compartment());
  const [wrap,setWrap]=useState(true);
  const dirty=text!==base.text,stale=revision!==undefined&&base.revision!==undefined&&revision>base.revision;
  const readonly=locked||saving||base.revision===undefined||base.truncated;
  const saveButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const theme=new Compartment(),scheme=matchMedia('(prefers-color-scheme: dark)');
    const colors=()=> (document.documentElement.dataset.appearance??(scheme.matches?'dark':'light'))==='dark'?oneDark:[];
    const editor=new EditorView({parent:host.current!,doc:file.text,extensions:[
      basicSetup,language(file.path),theme.of(colors()),access.of([]),wrapping.of(EditorView.lineWrapping),
      EditorState.lineSeparator.of(file.text.includes('\r\n')?'\r\n':'\n'),
      EditorView.contentAttributes.of({'aria-label':`Code de ${file.path}`,spellcheck:'false'}),
      EditorView.updateListener.of(update=>{if(update.docChanged)setText(update.state.sliceDoc());}),
      keymap.of([{key:'Mod-s',run:()=>{saveButton.current?.click();return true;}}]),
    ]});
    view.current=editor;
    const apply=()=>editor.dispatch({effects:theme.reconfigure(colors())});
    const observer=new MutationObserver(apply);
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-appearance']});
    scheme.addEventListener('change',apply);
    return ()=>{observer.disconnect();scheme.removeEventListener('change',apply);editor.destroy();view.current=null;};
  },[file,access,wrapping]);
  function toggleWrap() {
    view.current?.dispatch({effects:wrapping.reconfigure(wrap?[]:EditorView.lineWrapping)});
    setWrap(!wrap);
  }
  useEffect(()=>{view.current?.dispatch({effects:access.reconfigure([EditorState.readOnly.of(readonly),EditorView.editable.of(!readonly)])});},[readonly,access]);
  useEffect(()=>{onDirty(dirty);return ()=>onDirty(false);},[dirty,onDirty]);
  async function save() {
    if(!dirty||stale||readonly||base.revision===undefined)return;
    setSaving(true);setError('');
    try {
      await api.sources({action:'save',revision:base.revision,path:file.path,text});
      setBase({...base,text,revision:base.revision+1});onSaved();
    } catch(reason){setError(reason instanceof Error?reason.message:'Sauvegarde impossible.');}
    finally {setSaving(false);}
  }
  return <div className="source-editor">
    <div className="source-tools">
      <button className="icon-button" type="button" aria-label="Rechercher dans ce fichier" onClick={()=>{if(view.current)openSearchPanel(view.current);}}><Search size={16}/></button>
      <button className="icon-button" type="button" aria-label="Retour à la ligne" aria-pressed={wrap} title={wrap?'Afficher les lignes en entier avec défilement horizontal':'Activer le retour à la ligne'} onClick={toggleWrap}><WrapText size={17}/></button>
      {dirty?<button className="button primary" type="button" ref={saveButton} onClick={()=>void save()} disabled={readonly||stale||text.length>90000}><Save size={16}/>{saving?'Enregistrement…':'Sauvegarder'}</button>:
        <span className="muted small"><Check size={14}/> {readonly?'Lecture seule':'Enregistré'}</span>}
    </div>
    {(error||stale||text.length>90000)&&<p role="alert">{error||(stale?'Le projet a changé. Copiez votre texte et rouvrez le fichier.':'Ce fichier dépasse 90 000 caractères.')}</p>}
    <div className="source-container" ref={host}/>
    <div className="source-footer">{dirty?'Changer de fichier abandonne vos modifications.':null}<span>{text.length.toLocaleString('fr-FR')} caractères</span></div>
  </div>;
}
