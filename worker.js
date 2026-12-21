function runQuality({records,names,words,horizon}){
 const job=scanOfflineQuality(records,new Set(records),{gapMinutes:30,words,staffNames:names,horizon})
 return {findings:job.findings,staff:job.staff,checkedSessions:job.checkedSessions,dependsOnTime:job.dependsOnTime,background:true}
}
if(typeof self!=='undefined'){
 self.onmessage=e=>self.postMessage(runQuality(e.data))
}else{
 const {parentPort}=require('worker_threads')
 parentPort.once('message',input=>parentPort.postMessage(runQuality(input)))
}

