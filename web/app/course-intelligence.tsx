"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  kairoDb,
  newId,
  nowIso,
  type Course,
  type DocumentRecord,
  type ExtractedQuestion,
  type PracticeQuestion,
  type Professor,
  type SyllabusTopic,
  type Workspace,
} from "@/lib/local-db";
import { completeWithProvider } from "@/lib/ai-provider";
import { useAiSession } from "@/lib/ai-session";
import {
  deriveHistoricalPatterns,
  parseGeneratedPracticeQuestions,
  parsePyqQuestionCandidates,
  parseSyllabusOutline,
  scoreTopicPriorities,
  type QuestionCandidate,
  type SyllabusOutlineCandidate,
} from "@/lib/exam-intelligence";

export function CourseIntelligence({
  workspace,
  courses,
  documents,
}: {
  workspace: Workspace;
  courses: Course[];
  documents: DocumentRecord[];
}) {
  const [courseId, setCourseId] = useState(courses[0]?.id ?? "");
  const course = courses.find((item) => item.id === courseId);
  const courseDocuments = useMemo(
    () => documents.filter((document) => document.workspaceId === workspace.id && document.courseId === courseId),
    [documents, workspace.id, courseId],
  );
  return <main className="intelligence-page">
    <header className="intelligence-header">
      <div><small>LOCAL EXAM INTELLIGENCE</small><h1>Evidence before predictions.</h1><p>Set the current syllabus, map actual PYQs, then inspect deterministic topic priorities and historical patterns.</p></div>
      <label>COURSE<select value={courseId} onChange={event => setCourseId(event.target.value)}>{courses.map(item => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label>
    </header>
    {course ? <CourseIntelligenceBody key={course.id} workspace={workspace} course={course} documents={courseDocuments}/> : <section className="panel"><h2>Add a course first</h2><p>Exam intelligence is scoped to a course and its current syllabus.</p></section>}
    <style jsx>{`
      .intelligence-page{display:grid;gap:22px}.intelligence-header{display:flex;justify-content:space-between;align-items:end;gap:20px}.intelligence-header small,.eyebrow{color:#63826e;font-size:10px;font-weight:800;letter-spacing:1.4px}.intelligence-header h1{margin:8px 0;font-size:32px;letter-spacing:-1.2px;color:#1d3025}.intelligence-header p{margin:0;color:#69776e;max-width:680px;line-height:1.6}.intelligence-header label{display:grid;gap:7px;min-width:240px;color:#69756d;font-size:10px;letter-spacing:1px;font-weight:700}.intelligence-header select{padding:11px;border:1px solid #dfe6df;border-radius:8px;background:#fff;color:#26392e}
      @media(max-width:760px){.intelligence-header{align-items:stretch;flex-direction:column}.intelligence-header label{min-width:0}}
    `}</style>
  </main>;
}

function CourseIntelligenceBody({workspace,course,documents}:{workspace:Workspace;course:Course;documents:DocumentRecord[]}) {
  const [currentSyllabus,setCurrentSyllabus]=useState<{documentId:string;versionId:string}|null>(null);
  const [topics,setTopics]=useState<SyllabusTopic[]>([]);
  const [questions,setQuestions]=useState<ExtractedQuestion[]>([]);
  const [practice,setPractice]=useState<PracticeQuestion[]>([]);
  const [professors,setProfessors]=useState<Professor[]>([]);
  const [professorId,setProfessorId]=useState("");
  const [selectedTopicId,setSelectedTopicId]=useState("");
  const [outline,setOutline]=useState<SyllabusOutlineCandidate[]>([]);
  const [candidateDocumentId,setCandidateDocumentId]=useState("");
  const [candidates,setCandidates]=useState<QuestionCandidate[]>([]);
  const [questionYear,setQuestionYear]=useState("");
  const [importProfessorId,setImportProfessorId]=useState("");
  const [manual,setManual]=useState({level:"unit" as SyllabusTopic["level"],title:"",code:"",parentId:"",page:"",isNew:false});
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const ai=useAiSession();

  const refresh=useCallback(async()=>{
    const [syllabus,topicRows,questionRows,practiceRows,professorRows]=await Promise.all([
      kairoDb.courseSyllabi.get(course.id),
      kairoDb.syllabusTopics.where("[workspaceId+courseId]").equals([workspace.id,course.id]).toArray(),
      kairoDb.questions.where("[workspaceId+courseId]").equals([workspace.id,course.id]).toArray(),
      kairoDb.practiceQuestions.where("[workspaceId+courseId]").equals([workspace.id,course.id]).toArray(),
      kairoDb.professors.where("workspaceId").equals(workspace.id).toArray(),
    ]);
    setCurrentSyllabus(syllabus?{documentId:syllabus.documentId,versionId:syllabus.versionId}:null);
    setTopics(topicRows);setQuestions(questionRows);setPractice(practiceRows);setProfessors(professorRows);
    setSelectedTopicId(old=>topicRows.some(topic=>topic.id===old)?old:topicRows.find(topic=>topic.level==="topic")?.id??topicRows[0]?.id??"");
  },[course.id,workspace.id]);
  useEffect(()=>{void refresh().catch(()=>setError("Could not read this course's local intelligence records."));},[refresh]);
  const currentSyllabusDocument=documents.find(document=>document.id===currentSyllabus?.documentId);
  const currentTopics=topics.filter(topic=>topic.sourceDocumentId===currentSyllabus?.documentId&&topic.sourceVersionId===currentSyllabus?.versionId);
  const validTopicIds=new Set(currentTopics.map(topic=>topic.id));
  const currentQuestions=questions.filter(question=>question.provenance==="historical-pyq"&&question.topicIds.some(id=>validTopicIds.has(id)));
  const priorities=useMemo(()=>scoreTopicPriorities({topics:currentTopics,questions,professorId:professorId||undefined}),[currentTopics,questions,professorId]);
  const priorityMap=new Map(priorities.map(priority=>[priority.topicId,priority]));
  const selectedTopic=currentTopics.find(topic=>topic.id===selectedTopicId);
  const selectedQuestions=currentQuestions.filter(question=>question.topicIds.includes(selectedTopicId));
  const patterns=deriveHistoricalPatterns(selectedQuestions);
  const syllabusDocs=documents.filter(document=>document.kind==="syllabus"&&document.processingStatus==="completed");
  const pyqDocs=documents.filter(document=>["previous-question-paper","professor-paper"].includes(document.kind)&&document.processingStatus==="completed");
  const childTopics=(parentId:string)=>currentTopics.filter(topic=>topic.parentId===parentId);

  async function setCurrentSyllabusDocument(documentId:string){
    const document=documents.find(item=>item.id===documentId);
    if(!document)return;
    setBusy(true);setError("");setNotice("");
    try{
      await kairoDb.courseSyllabi.put({id:course.id,workspaceId:workspace.id,courseId:course.id,documentId:document.id,versionId:document.activeVersionId,updatedAt:nowIso()});
      setOutline([]);await refresh();setNotice(`Current syllabus set to ${document.name}, version ${document.activeVersionId.slice(0,8)}.`);
    }catch{setError("Could not save the current syllabus selection locally.");}finally{setBusy(false);}
  }
  async function previewOutline(){
    if(!currentSyllabus)return;setError("");setNotice("");
    const pages=await kairoDb.documentPages.where("versionId").equals(currentSyllabus.versionId).toArray();
    pages.sort((a,b)=>(a.pageNumber??0)-(b.pageNumber??0));
    const parsed=parseSyllabusOutline(pages);
    setOutline(parsed);
    if(!parsed.length)setNotice("No explicit unit or bullet headings were detected. Add units and topics manually below; no syllabus topics were guessed.");
  }
  async function saveOutline(){
    if(!currentSyllabus||!outline.length)return;setBusy(true);setError("");
    try{
      const candidateIds=new Map<string,string>();const rows:SyllabusTopic[]=[];const stamp=nowIso();
      for(const item of outline){
        const existing=currentTopics.find(topic=>topic.level===item.level&&topic.title.toLowerCase()===item.title.toLowerCase()&&topic.sourcePageNumber===item.pageNumber);
        if(existing){candidateIds.set(item.key,existing.id);continue;}
        const id=newId();candidateIds.set(item.key,id);
        rows.push({id,workspaceId:workspace.id,courseId:course.id,parentId:item.parentKey?candidateIds.get(item.parentKey):undefined,code:item.code,title:item.title,description:undefined,order:rows.length,isNewInCurrentSyllabus:false,level:item.level,sourceDocumentId:currentSyllabus.documentId,sourceVersionId:currentSyllabus.versionId,sourcePageNumber:item.pageNumber,createdAt:stamp,updatedAt:stamp});
      }
      if(rows.length)await kairoDb.syllabusTopics.bulkAdd(rows);
      await refresh();setNotice(`Saved ${rows.length} syllabus outline entries with their source references.`);setOutline([]);
    }catch{setError("Could not save the syllabus outline. Existing topics were left unchanged.");}finally{setBusy(false);}
  }
  async function addManualTopic(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();if(!currentSyllabus||!manual.title.trim())return;setError("");
    const stamp=nowIso();const row:SyllabusTopic={id:newId(),workspaceId:workspace.id,courseId:course.id,parentId:manual.level==="unit"?undefined:manual.parentId||undefined,code:manual.code.trim()||undefined,title:manual.title.trim(),order:currentTopics.length,isNewInCurrentSyllabus:manual.isNew,level:manual.level,sourceDocumentId:currentSyllabus.documentId,sourceVersionId:currentSyllabus.versionId,sourcePageNumber:manual.page?Number(manual.page):undefined,createdAt:stamp,updatedAt:stamp};
    try{await kairoDb.syllabusTopics.add(row);setManual({...manual,title:"",code:"",page:"",isNew:false});await refresh();setNotice("Syllabus topic saved locally with its source reference.");}catch{setError("Could not save this syllabus topic.");}
  }
  async function deleteTopic(topic:SyllabusTopic){
    if(childTopics(topic.id).length){setError("Remove child topics first so the syllabus hierarchy stays intact.");return;}
    const mapped=questions.filter(question=>question.topicIds.includes(topic.id));
    try{await kairoDb.transaction("rw",kairoDb.syllabusTopics,kairoDb.questions,async()=>{await kairoDb.syllabusTopics.delete(topic.id);for(const question of mapped)await kairoDb.questions.update(question.id,{topicIds:question.topicIds.filter(id=>id!==topic.id)});});await refresh();setNotice("Topic removed from the current local syllabus; historical questions were retained and unmapped.");}catch{setError("Could not remove this topic.");}
  }
  async function extractCandidates(){
    const document=documents.find(item=>item.id===candidateDocumentId);if(!document)return;
    setBusy(true);setError("");setNotice("");
    try{const pages=await kairoDb.documentPages.where("versionId").equals(document.activeVersionId).toArray();pages.sort((a,b)=>(a.pageNumber??0)-(b.pageNumber??0));setCandidates(parsePyqQuestionCandidates(pages));if(!questionYear)setQuestionYear("");}
    catch{setError("Could not read the selected PYQ's extracted pages.");}finally{setBusy(false);}
  }
  async function saveCandidates(){
    const document=documents.find(item=>item.id===candidateDocumentId);if(!document||!candidates.length)return;
    const year=questionYear?Number(questionYear):undefined;
    if(year&&(!Number.isInteger(year)||year<1900||year>2200)){setError("Enter a valid exam year.");return;}
    setBusy(true);setError("");setNotice("");
    try{
      const existing=await kairoDb.questions.where("sourceDocumentId").equals(document.id).toArray();
      const priorKeys=new Set(existing.filter(question=>question.sourceVersionId===document.activeVersionId).map(question=>`${question.pageNumber??"doc"}|${question.questionNumber??""}|${question.text.toLowerCase()}`));
      const stamp=nowIso();const rows=candidates.filter(candidate=>!priorKeys.has(`${candidate.pageNumber??"doc"}|${candidate.questionNumber??""}|${candidate.text.toLowerCase()}`)).map(candidate=>({id:newId(),workspaceId:workspace.id,courseId:course.id,sourceDocumentId:document.id,sourceVersionId:document.activeVersionId,pageNumber:candidate.pageNumber,questionNumber:candidate.questionNumber,text:candidate.text,marks:candidate.marks,questionType:candidate.questionType,topicIds:[],professorId:importProfessorId||undefined,extractionConfidence:candidate.confidence,provenance:"historical-pyq" as const,examYear:year,createdAt:stamp}));
      if(rows.length)await kairoDb.questions.bulkAdd(rows);await refresh();setNotice(`Saved ${rows.length} new historical question(s). Review the segmentation and map each question to current syllabus topics.`);setCandidates([]);
    }catch{setError("Could not save the extracted question candidates.");}finally{setBusy(false);}
  }
  async function updateQuestion(question:ExtractedQuestion,patch:Partial<ExtractedQuestion>){await kairoDb.questions.update(question.id,patch);await refresh();}
  return <div className="intelligence-body">
    {notice&&<div className="info" role="status">{notice}</div>}{error&&<div className="notice" role="alert">{error}</div>}
    <section className="panel syllabus-panel"><div className="section-head"><div><small>STRICT CURRENT-SYLLABUS BOUNDARY</small><h2>Choose and inspect the current syllabus</h2></div></div><div className="inline-form"><label>PROCESSED SYLLABUS<select value={currentSyllabus?.documentId??""} onChange={event=>void setCurrentSyllabusDocument(event.target.value)}><option value="">Choose current syllabus</option>{syllabusDocs.map(document=><option key={document.id} value={document.id}>{document.name}</option>)}</select></label>{currentSyllabusDocument&&<p className="modal-note">Current: {currentSyllabusDocument.name} · version {currentSyllabus?.versionId.slice(0,8)}</p>}</div>{currentSyllabus&&<><div className="action-row"><button className="secondary" disabled={busy} onClick={()=>void previewOutline()}>Preview structured outline</button>{outline.length>0&&<button className="primary" disabled={busy} onClick={()=>void saveOutline()}>Save {outline.length} outline entries</button>}</div>{outline.length>0&&<div className="outline-preview"><b>Review detected headings before saving</b>{outline.map(item=><div key={item.key} className="outline-row"><span>{item.level}</span><b>{item.code?`${item.code} · `:""}{item.title}</b><small>{item.pageNumber?`page ${item.pageNumber}`:"document-level source"}</small></div>)}</div>}<div className="topic-manager"><div className="section-head"><div><small>CURRENT TOPICS</small><h3>{currentTopics.length} syllabus entries</h3></div></div>{currentTopics.map(topic=><div className="topic-admin-row" key={topic.id}><span className="topic-level">{topic.level}</span><b>{topic.code?`${topic.code} · `:""}{topic.title}</b><small>{topic.sourcePageNumber?`p. ${topic.sourcePageNumber}`:"document-level source"}{topic.isNewInCurrentSyllabus?" · new": ""}</small><button className="remove" aria-label={`Remove ${topic.title}`} onClick={()=>void deleteTopic(topic)}>×</button></div>)}<form className="inline-form" onSubmit={event=>void addManualTopic(event)}><label>ADD SYLLABUS ENTRY<select value={manual.level} onChange={event=>setManual(value=>({...value,level:event.target.value as SyllabusTopic["level"],parentId:""}))}><option value="unit">Unit</option><option value="topic">Topic</option><option value="subtopic">Subtopic</option></select></label>{manual.level!=="unit"&&<label>PARENT<select required value={manual.parentId} onChange={event=>setManual(value=>({...value,parentId:event.target.value}))}><option value="">Choose parent</option>{currentTopics.filter(topic=>topic.level===(manual.level==="topic"?"unit":"topic")).map(topic=><option key={topic.id} value={topic.id}>{topic.title}</option>)}</select></label>}<label>CODE<input value={manual.code} onChange={event=>setManual(value=>({...value,code:event.target.value}))} placeholder="Unit II / 2.1"/></label><label>TITLE<input required value={manual.title} onChange={event=>setManual(value=>({...value,title:event.target.value}))} placeholder="Topic title"/></label><label>SYLLABUS PAGE<input type="number" min="1" value={manual.page} onChange={event=>setManual(value=>({...value,page:event.target.value}))} placeholder="Optional"/></label><label className="checkbox-label"><input type="checkbox" checked={manual.isNew} onChange={event=>setManual(value=>({...value,isNew:event.target.checked}))}/>New in current syllabus</label><button className="secondary" disabled={!currentSyllabus}>Add entry</button></form></div></>}</section>

    <section className="panel pyq-panel"><div className="section-head"><div><small>HISTORICAL SOURCE DATA</small><h2>Extract and map actual PYQs</h2></div><span className="source-badge">ACTUAL HISTORICAL QUESTIONS</span></div><div className="inline-form"><label>PROCESSED PYQ DOCUMENT<select value={candidateDocumentId} onChange={event=>setCandidateDocumentId(event.target.value)}><option value="">Choose a question paper</option>{pyqDocs.map(document=><option key={document.id} value={document.id}>{document.name}</option>)}</select></label><label>EXAM YEAR<input type="number" min="1900" max="2200" value={questionYear} onChange={event=>setQuestionYear(event.target.value)} placeholder="Optional but improves recency evidence"/></label><label>PROFESSOR · OPTIONAL<select value={importProfessorId} onChange={event=>setImportProfessorId(event.target.value)}><option value="">Not specified</option>{professors.map(professor=><option key={professor.id} value={professor.id}>{professor.name}</option>)}</select></label><button className="secondary" disabled={!candidateDocumentId||busy} onClick={()=>void extractCandidates()}>{busy?"Reading locally…":"Extract candidates"}</button></div><p className="modal-note">Question segmentation is heuristic. Review the candidates before saving; each stays linked to its original document version and page.</p>{candidates.length>0&&<div className="candidate-review"><b>{candidates.length} candidate(s) · remove false detections before saving</b>{candidates.map((candidate,index)=><div className="candidate-row" key={`${candidate.pageNumber}-${candidate.questionNumber}-${index}`}><span>{candidate.questionNumber?`Q${candidate.questionNumber}`:"Unnumbered"} · {candidate.pageNumber?`p. ${candidate.pageNumber}`:"document-level"} · {Math.round(candidate.confidence*100)}% parse confidence</span><p>{candidate.text}</p><button className="remove" onClick={()=>setCandidates(rows=>rows.filter((_,position)=>position!==index))}>Remove candidate</button></div>)}<button className="primary" disabled={busy} onClick={()=>void saveCandidates()}>Save reviewed candidates as historical PYQs</button></div>}</section>

    <section className="panel ranking-panel"><div className="section-head"><div><small>DETERMINISTIC · CURRENT SYLLABUS ONLY</small><h2>Topic priorities</h2></div><label>PROFESSOR PATTERN<select value={professorId} onChange={event=>setProfessorId(event.target.value)}><option value="">All mapped papers</option>{professors.map(professor=><option key={professor.id} value={professor.id}>{professor.name}</option>)}</select></label></div>{!currentSyllabus?<p className="empty">Choose a current syllabus before calculating priorities.</p>:!currentTopics.length?<p className="empty">Import or add topics from the selected syllabus. Topics without history will still appear with no-evidence status.</p>:<><p className="modal-note">Priority index (0–100) combines mapped-paper frequency, known marks, recorded exam-year recency, and the selected professor’s mapped papers. Missing data is excluded; no likelihood or probability is inferred.</p><div className="ranking-grid"><div className="heatmap-list">{currentTopics.filter(topic=>topic.level==="unit").sort((a,b)=>a.order-b.order).map(unit=>{const unitTopics=currentTopics.filter(topic=>topic.parentId===unit.id&&topic.level==="topic");return <article className="unit-heatmap" key={unit.id}><h3>{unit.code?`${unit.code} · `:""}{unit.title}</h3><div>{unitTopics.map(topic=>{const priority=priorityMap.get(topic.id);const shade=priority?Math.max(8,priority.score):8;return <button key={topic.id} className={`heat-cell ${selectedTopicId===topic.id?"selected":""}`} style={{"--heat":shade} as React.CSSProperties} onClick={()=>setSelectedTopicId(topic.id)}><span>{topic.title}</span><b>{priority?.score??0}</b></button>;})}</div></article>;})}</div><div className="priority-list">{priorities.map(priority=>{const topic=currentTopics.find(item=>item.id===priority.topicId)!;return <button className={`priority-row ${selectedTopicId===topic.id?"active":""}`} key={topic.id} onClick={()=>setSelectedTopicId(topic.id)}><span className={`evidence ${priority.evidenceStrength}`}>{priority.evidenceStrength}</span><b>{topic.title}</b><strong>{priority.score}</strong><small>{priority.tier==="new-topic"?"Current syllabus · no PYQ evidence":`${priority.paperCount} paper(s) · ${priority.questionCount} question(s)`}</small></button>;})}</div></div></>}</section>

    {selectedTopic&&<section className="panel topic-evidence"><div className="section-head"><div><small>OBSERVED HISTORY · NOT A FORECAST</small><h2>{selectedTopic.title}</h2></div><span className="score-pill">Priority {priorityMap.get(selectedTopic.id)?.score??0}/100</span></div><ul className="reason-list">{(priorityMap.get(selectedTopic.id)?.reasons??[]).map(reason=><li key={reason}>{reason}</li>)}</ul><div className="pattern-list"><h3>Historical question patterns</h3>{patterns.length?patterns.map(pattern=><article className="pattern-row" key={pattern.label}><b>{pattern.label}</b><span>{pattern.paperCount} paper(s) · {pattern.questionCount} question(s)</span><div>{pattern.questionIds.map(id=>{const question=questions.find(row=>row.id===id)!;return <HistoricalCitation key={id} question={question} documents={documents}/>;})}</div></article>):<p className="empty">No mapped PYQs for this current-syllabus topic. The topic remains in the ranking without historical claims.</p>}</div><PracticeGenerator topic={selectedTopic} questions={selectedQuestions} documents={documents} workspace={workspace} course={course} saved={practice.filter(item=>item.topicId===selectedTopic.id)} onSaved={refresh}/></section>}

    <style jsx>{`
      .intelligence-body{display:grid;gap:18px}.section-head{display:flex;align-items:end;justify-content:space-between;gap:15px}.section-head h2{margin:6px 0 0;font-size:21px;color:#203329}.section-head h3{margin:5px 0 0;color:#334b3d}.section-head small{color:#789080;font-size:9px;letter-spacing:1.2px;font-weight:800}.inline-form{display:flex;align-items:end;gap:11px;flex-wrap:wrap;margin:18px 0}.inline-form label,.section-head label{display:grid;gap:6px;color:#6a776e;font-size:9px;letter-spacing:.8px;font-weight:800}.inline-form input,.inline-form select,.section-head select{min-width:140px;padding:10px;border:1px solid #dfe7df;border-radius:8px;background:white;color:#203329;font:13px Arial}.inline-form button,.action-row button{white-space:nowrap}.action-row{display:flex;gap:9px;margin:12px 0}.modal-note{color:#748077;font-size:12px;line-height:1.55}.outline-preview{display:grid;gap:6px;padding:14px;border-radius:10px;background:#f6f9f5}.outline-row{display:grid;grid-template-columns:80px 1fr auto;gap:10px;padding:7px;border-bottom:1px solid #e8eee8;font-size:12px}.outline-row span,.outline-row small{color:#728076}.topic-admin-row,.material-row,.candidate-row,.pattern-row{display:flex;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid #edf1ed}.topic-admin-row b{flex:1}.topic-admin-row small,.topic-level{color:#748178;font-size:11px}.topic-level{min-width:65px;text-transform:uppercase;letter-spacing:.6px}.checkbox-label{display:flex!important;align-items:center;gap:7px}.source-badge,.score-pill{border-radius:999px;padding:7px 11px;background:#eaf3eb;color:#296143;font-size:9px;font-weight:800;letter-spacing:.7px}.candidate-review{display:grid;gap:10px;background:#f8faf7;padding:15px;border-radius:10px}.candidate-row{display:grid;grid-template-columns:1fr auto}.candidate-row span,.candidate-row p{grid-column:1}.candidate-row p{margin:0;line-height:1.5;color:#314238}.candidate-row button{grid-column:2;grid-row:1/3}.ranking-grid{display:grid;grid-template-columns:1.15fr .85fr;gap:20px}.heatmap-list,.priority-list{display:grid;gap:10px;align-content:start}.unit-heatmap{padding:14px;border:1px solid #e8ede8;border-radius:10px}.unit-heatmap h3{margin:0 0 10px;color:#344b3b;font-size:14px}.unit-heatmap>div{display:flex;flex-wrap:wrap;gap:7px}.heat-cell{display:flex;gap:10px;align-items:center;border:1px solid #e1e8e1;border-radius:8px;padding:8px 10px;background:color-mix(in srgb,#e4f2e4 calc(var(--heat)*1%),white);color:#26382e;cursor:pointer}.heat-cell.selected{outline:2px solid #57906b}.heat-cell span{font-size:11px}.heat-cell b{font-size:12px}.priority-row{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:8px;text-align:left;padding:11px;border:1px solid #e7ece7;border-radius:9px;background:#fff;color:#26382e;cursor:pointer}.priority-row.active{border-color:#8bb89b;background:#f6fbf6}.priority-row small{grid-column:2/4;color:#748077}.priority-row strong{font-size:19px}.evidence{border-radius:99px;padding:4px 7px;font-size:9px;text-transform:uppercase}.evidence.high{background:#d9eedf;color:#2a6840}.evidence.medium{background:#edf1d9;color:#68732c}.evidence.low{background:#f6ecd8;color:#95621c}.evidence.none{background:#edf0ed;color:#68736b}.reason-list{color:#536257;font-size:12px;line-height:1.7}.pattern-list{display:grid;gap:8px;margin:18px 0}.pattern-list h3{margin:0;color:#304639}.pattern-row{display:grid;grid-template-columns:1fr auto}.pattern-row span,.pattern-row>div{grid-column:1/-1;color:#68756d;font-size:11px}.pattern-row>div{display:flex;flex-wrap:wrap;gap:8px}.citation{padding:7px 9px;border-radius:8px;background:#f2f6f2;color:#405646}.citation b{font-size:10px}.citation p{margin:5px 0 0;font-size:11px;line-height:1.45;color:#667269}.empty{color:#77837a;font-size:13px;padding:12px 0}.error,.notice{color:#9a3329}.intelligence-body :global(.remove){border:0;background:transparent;color:#7f8b82;font-size:20px;cursor:pointer}.intelligence-body :global(.primary),.intelligence-body :global(.secondary){border:0;border-radius:8px;padding:10px 13px;cursor:pointer}.intelligence-body :global(.primary){background:#245a3d;color:white}.intelligence-body :global(.secondary){background:#eff4ef;color:#315842}.intelligence-body :global(button:disabled){opacity:.5;cursor:not-allowed}
      @media(max-width:820px){.ranking-grid{grid-template-columns:1fr}.section-head{align-items:start;flex-direction:column}.inline-form{align-items:stretch;flex-direction:column}.inline-form label,.inline-form input,.inline-form select{width:100%}.topic-admin-row,.material-row{align-items:start;flex-wrap:wrap}.pattern-row{grid-template-columns:1fr}.candidate-row{grid-template-columns:1fr}.candidate-row button{grid-column:1;grid-row:auto}.outline-row{grid-template-columns:65px 1fr}.outline-row small{grid-column:2}}
    `}</style>
  </div>;
}

function HistoricalCitation({question,documents}:{question:ExtractedQuestion;documents:DocumentRecord[]}) {
  const document=documents.find(item=>item.id===question.sourceDocumentId);
  return <span className="citation"><b>Actual PYQ · {document?.name??"Source document"}{question.pageNumber?` · p. ${question.pageNumber}`:" · document-level"}{question.questionNumber?` · Q${question.questionNumber}`:""}</b><p>{question.text}</p></span>;
}

function PracticeGenerator({topic,questions,documents,workspace,course,saved,onSaved}:{topic:SyllabusTopic;questions:ExtractedQuestion[];documents:DocumentRecord[];workspace:Workspace;course:Course;saved:Array<{id:string;text:string;marks?:number;difficulty:string;model:string;supportingQuestionIds:string[]}>;onSaved:()=>Promise<void>}) {
  const ai=useAiSession();const [evidenceIds,setEvidenceIds]=useState<string[]>([]);const [consented,setConsented]=useState(false);const [busy,setBusy]=useState(false);const [error,setError]=useState("");const [notice,setNotice]=useState("");
  const selectedEvidence=questions.filter(question=>evidenceIds.includes(question.id));
  useEffect(()=>setEvidenceIds(questions.slice(0,3).map(question=>question.id)),[topic.id,questions]);
  async function generate(){
    if(!consented){setError("Confirm the document-context consent before requesting generation.");return;}
    if(!ai.preferences){setError("Configure a BYOK provider or local Ollama in AI provider settings first.");return;}
    if(ai.preferences.provider!=="ollama"&&!ai.apiKey){setError("Enter the BYOK key in AI provider settings. It remains in tab memory.");return;}
    setBusy(true);setError("");setNotice("");
    try{
      const evidence=selectedEvidence.slice(0,3);
      const passages=[`Current syllabus topic: ${topic.title}. ${topic.description??""}`, ...evidence.map(question=>{const doc=documents.find(item=>item.id===question.sourceDocumentId);return `Historical PYQ: ${doc?.name??"source"}${question.pageNumber?`, page ${question.pageNumber}`:""}${question.questionNumber?`, question ${question.questionNumber}`:""}: ${question.text.slice(0,900)}`;})];
      const prompt="Create 2 to 4 additional practice questions for this current syllabus topic. They are practice exercises, not predictions or guaranteed exam questions. Do not invent citations, probabilities, or historical facts. Return only a JSON array with objects shaped as {\"text\":\"...\",\"marks\":4,\"difficulty\":\"easy|medium|hard\"}. Marks may be omitted when unknown.";
      const response=await completeWithProvider({...ai.preferences,apiKey:ai.apiKey,messages:[{role:"user",content:prompt}],documentContext:{passages,explicitConsent:true}});
      const items=parseGeneratedPracticeQuestions(response);const timestamp=nowIso();
      await kairoDb.practiceQuestions.bulkAdd(items.map(item=>({id:newId(),workspaceId:workspace.id,courseId:course.id,topicId:topic.id,...item,provenance:"ai-generated" as const,provider:ai.preferences!.provider,model:ai.preferences!.model,supportingQuestionIds:evidence.map(question=>question.id),createdAt:timestamp})));
      await onSaved();setNotice(`${items.length} AI-generated practice question(s) saved locally.`);
    }catch(reason){setError(reason instanceof Error?reason.message:"Generation failed. No questions were stored.");}finally{setBusy(false);setConsented(false);}
  }
  return <div className="practice-generator"><div className="section-head"><div><small>ACTUAL HISTORY AND GENERATED PRACTICE ARE SEPARATE</small><h3>Practice questions</h3></div></div>{questions.length>0&&<div className="evidence-selection"><b>Optional supporting PYQs · select up to 3</b>{questions.map(question=>{const source=documents.find(item=>item.id===question.sourceDocumentId);return <label key={question.id}><input type="checkbox" checked={evidenceIds.includes(question.id)} disabled={!evidenceIds.includes(question.id)&&evidenceIds.length>=3} onChange={event=>setEvidenceIds(ids=>event.target.checked?[...ids,question.id]:ids.filter(id=>id!==question.id))}/>{source?.name??"PYQ"}{question.pageNumber?` · page ${question.pageNumber}`:" · document-level"}: {question.text.slice(0,170)}{question.text.length>170?"…":""}</label>;})}</div>}{ai.preferences&&<p className="modal-note">Configured provider: {ai.preferences.provider} · {ai.preferences.model}. The selected topic and checked PYQ excerpts will be sent directly from this browser to that provider only after you consent below. KAIRO&apos;s backend is not used.</p>}<label className="consent"><input type="checkbox" checked={consented} onChange={event=>setConsented(event.target.checked)}/>I consent to send this syllabus topic and {selectedEvidence.length} selected PYQ excerpt(s) to {ai.preferences?.provider??"my configured provider"} for practice-question generation.</label><button className="primary" disabled={busy||!consented||!ai.preferences||(ai.preferences.provider!=="ollama"&&!ai.apiKey)} onClick={()=>void generate()}>{busy?"Generating locally/directly…":"Generate practice questions"}</button>{error&&<p className="error" role="alert">{error}</p>}{notice&&<p className="notice" role="status">{notice}</p>}{saved.map(item=><article className="generated-question" key={item.id}><span className="generated-badge">AI-GENERATED PRACTICE · NOT A PREDICTION</span><p>{item.text}</p><small>{item.marks?`${item.marks} marks · `:"Marks not specified · "}{item.difficulty} · {item.model}</small>{item.supportingQuestionIds.length>0&&<div className="generated-citations">{item.supportingQuestionIds.map(id=>{const question=questions.find(row=>row.id===id);return question?<HistoricalCitation key={id} question={question} documents={documents}/>:null;})}</div>}</article>)}<p className="modal-note"><Link href="/settings/ai">Manage BYOK or local Ollama settings</Link>. Without a configured API key or Ollama model, local scoring and historical pattern analysis still work.</p><style jsx>{`
    .practice-generator{display:grid;gap:11px;margin-top:22px;padding-top:18px;border-top:1px solid #e8eee8}.evidence-selection{display:grid;gap:7px;padding:12px;background:#f7f9f6;border-radius:9px}.evidence-selection b{font-size:11px;color:#425849}.evidence-selection label,.consent{display:flex;align-items:start;gap:8px;color:#526055;font-size:11px;line-height:1.5}.consent{padding:12px;border:1px solid #eadcb8;background:#fffaf0;border-radius:8px}.generated-question{display:grid;gap:6px;padding:14px;border:1px solid #e6ebe6;border-radius:10px}.generated-question p{margin:0;color:#283a2f;line-height:1.55}.generated-question small{color:#69776e}.generated-citations{display:grid;gap:6px}.generated-badge{justify-self:start;border-radius:99px;padding:5px 8px;background:#eee8f8;color:#66468d;font-size:9px;font-weight:800;letter-spacing:.5px}.error{color:#a33d32;font-size:12px}.notice{color:#2b7045;font-size:12px}.practice-generator :global(.primary){justify-self:start;border:0;border-radius:8px;padding:10px 13px;background:#245a3d;color:#fff;cursor:pointer}.practice-generator :global(button:disabled){opacity:.5;cursor:not-allowed}.practice-generator :global(a){color:#315f42}
  `}</style></div>;
}
