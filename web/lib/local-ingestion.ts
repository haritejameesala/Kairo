import { kairoDb, newId, nowIso, type DocumentRecord, type IngestionJob } from "./local-db";

type ExtractedPage = { pageNumber?:number; text:string; method:"text"|"ocr"|"mixed"; hasImages:boolean };
type IngestionResult = { pages:number; chunks:number; characters:number };

const MAX_CHUNK_CHARS=1400;
const OVERLAP_CHARS=180;
const PDF_WORKER_URL=new URL("../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs",import.meta.url).toString();

type PdfJsWorkerOptions={GlobalWorkerOptions:{workerSrc:string}};

export function configurePdfWorker(pdfjs:PdfJsWorkerOptions):void{
 pdfjs.GlobalWorkerOptions.workerSrc=PDF_WORKER_URL;
}

function splitText(text:string):string[]{
 const clean=text.replace(/\r/g,"").replace(/[ \t]+/g," ").replace(/\n{3,}/g,"\n\n").trim();
 if(!clean)return [];
 const chunks:string[]=[];let start=0;
 while(start<clean.length){
  let end=Math.min(start+MAX_CHUNK_CHARS,clean.length);
  if(end<clean.length){const boundary=Math.max(clean.lastIndexOf("\n",end),clean.lastIndexOf(". ",end),clean.lastIndexOf(" ",end));if(boundary>start+MAX_CHUNK_CHARS*0.55)end=boundary+1;}
  const part=clean.slice(start,end).trim();if(part)chunks.push(part);
  if(end>=clean.length)break;
  start=Math.max(start+1,end-OVERLAP_CHARS);
 }
 return chunks;
}

async function extractPdf(file:Blob):Promise<ExtractedPage[]>{
 const pdfjs=await import("pdfjs-dist/legacy/build/pdf.mjs");
 configurePdfWorker(pdfjs);
 const data=new Uint8Array(await file.arrayBuffer());
 const task=pdfjs.getDocument({data, isEvalSupported:false, useSystemFonts:true});
 const pdf=await task.promise;const pages:ExtractedPage[]=[];
 try{
  for(let pageNo=1;pageNo<=pdf.numPages;pageNo++){
   const page=await pdf.getPage(pageNo);const content=await page.getTextContent();
   const text=content.items.map((item:any)=>"str" in item?item.str:"").filter(Boolean).join(" ");
   pages.push({pageNumber:pageNo,text,method:"text",hasImages:false});
   page.cleanup();
  }
 }finally{await pdf.destroy();}
 return pages;
}

async function extractDocx(file:Blob):Promise<ExtractedPage[]>{
 const mammoth=await import("mammoth/mammoth.browser");
 const result=await mammoth.extractRawText({arrayBuffer:await file.arrayBuffer()});
 return [{text:result.value.trim(),method:"text",hasImages:false}];
}

async function extractPptx(file:Blob):Promise<ExtractedPage[]>{
 const JSZip=(await import("jszip")).default;const zip=await JSZip.loadAsync(file);
 const names=Object.keys(zip.files).filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a,b)=>Number(a.match(/slide(\d+)/)?.[1])-Number(b.match(/slide(\d+)/)?.[1]));
 const pages:ExtractedPage[]=[];
 for(let i=0;i<names.length;i++){
  const xml=await zip.file(names[i])!.async("string");
  const doc=new DOMParser().parseFromString(xml,"application/xml");
  const text=Array.from(doc.getElementsByTagName("a:t")).map(n=>n.textContent||"").filter(Boolean).join(" ");
  pages.push({pageNumber:i+1,text,method:"text",hasImages:doc.getElementsByTagName("p:pic").length>0});
 }
 return pages;
}

async function extractTextFile(file:Blob):Promise<ExtractedPage[]>{
 return [{text:await file.text(),method:"text",hasImages:false}];
}

async function extract(file:Blob,name:string,mime:string):Promise<ExtractedPage[]>{
 const lower=name.toLowerCase();
 if(mime==="application/pdf"||lower.endsWith(".pdf"))return extractPdf(file);
 if(lower.endsWith(".docx")||mime.includes("wordprocessingml"))return extractDocx(file);
 if(lower.endsWith(".pptx")||mime.includes("presentationml"))return extractPptx(file);
 if(lower.endsWith(".txt")||mime.startsWith("text/"))return extractTextFile(file);
 throw new Error("This file type is not supported yet. Upload PDF, DOCX, PPTX or TXT.");
}

export async function processLocalDocument(documentId:string,workspaceId:string):Promise<IngestionResult>{
 const doc=await kairoDb.documents.get(documentId);
 if(!doc||doc.workspaceId!==workspaceId)throw new Error("Document not found in this workspace.");
 const version=await kairoDb.documentVersions.get(doc.activeVersionId);
 if(!version||version.workspaceId!==workspaceId)throw new Error("Document version is missing.");
 const stored=await kairoDb.documentFiles.get(version.id);
 if(!stored)throw new Error("Original file is missing from local storage.");
 const job=await kairoDb.ingestionJobs.where("[workspaceId+status]").equals([workspaceId,"queued"]).filter(j=>j.documentId===documentId&&j.versionId===version.id).first();
 const timestamp=nowIso();
 const jobId=job?.id||newId();
 const running:IngestionJob={id:jobId,workspaceId,documentId,versionId:version.id,status:"processing",stage:"extracting",progress:5,createdAt:job?.createdAt||timestamp,updatedAt:timestamp};
 await kairoDb.transaction("rw",kairoDb.documents,kairoDb.ingestionJobs,async()=>{
  await kairoDb.documents.update(documentId,{processingStatus:"processing",updatedAt:timestamp});
  await kairoDb.ingestionJobs.put(running);
 });
 try{
  const pages=await extract(stored.blob,doc.name,doc.mimeType);
  if(!pages.length||!pages.some(p=>p.text.trim()))throw new Error("No selectable text was found. Scanned PDFs and image-only slides need OCR, which is not included in this build.");
  const pageRows=pages.map(p=>({id:newId(),workspaceId,documentId,versionId:version.id,pageNumber:p.pageNumber,text:p.text,extractionMethod:p.method,hasImages:p.hasImages,createdAt:nowIso()}));
  const chunkRows=pages.flatMap(p=>splitText(p.text).map((content,ordinal)=>({id:newId(),workspaceId,courseId:doc.courseId,documentId,versionId:version.id,pageStart:p.pageNumber,pageEnd:p.pageNumber,ordinal,content,createdAt:nowIso()})));
  const doneAt=nowIso();
  await kairoDb.transaction("rw",kairoDb.documentPages,kairoDb.chunks,kairoDb.documents,kairoDb.ingestionJobs,async()=>{
   await kairoDb.documentPages.where("versionId").equals(version.id).delete();
   await kairoDb.chunks.where("[documentId+versionId]").equals([documentId,version.id]).delete();
   await kairoDb.documentPages.bulkAdd(pageRows);
   if(chunkRows.length)await kairoDb.chunks.bulkAdd(chunkRows);
   await kairoDb.documents.update(documentId,{processingStatus:"completed",updatedAt:doneAt});
   await kairoDb.ingestionJobs.put({...running,status:"completed",stage:"done",progress:100,updatedAt:doneAt});
  });
  return {pages:pageRows.length,chunks:chunkRows.length,characters:pages.reduce((n,p)=>n+p.text.length,0)};
 }catch(error){
  const message=error instanceof Error?error.message:"Document extraction failed.";
  const failedAt=nowIso();
  await kairoDb.transaction("rw",kairoDb.documents,kairoDb.ingestionJobs,async()=>{
   await kairoDb.documents.update(documentId,{processingStatus:"failed",updatedAt:failedAt});
   await kairoDb.ingestionJobs.put({...running,status:"failed",stage:"queued",progress:0,error:message,updatedAt:failedAt});
  });
  throw error;
 }
}
