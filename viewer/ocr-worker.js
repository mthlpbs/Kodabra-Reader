let script;
export async function makeEnglishWorker(){
  const path=name=>chrome.runtime.getURL('lib/tesseract/'+name);
  if(!globalThis.Tesseract){
    script??=new Promise((resolve,reject)=>{
      const tag=document.createElement('script');
      tag.onload=resolve;
      tag.onerror=()=>{script=null;reject(Error('The local OCR library is unavailable.'));};
      tag.src=path('tesseract.min.js');
      document.head.append(tag);
    });
    await script;
  }
  const {createWorker,OEM,PSM}=globalThis.Tesseract;
  const worker=await createWorker('eng',OEM.LSTM_ONLY,{
    workerPath:path('worker.min.js'),corePath:path('tesseract-core-lstm.wasm.js'),
    langPath:path(''),workerBlobURL:false,cacheMethod:'none',
  });
  await worker.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT});
  return worker;
}
