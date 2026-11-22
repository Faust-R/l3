class PCM extends AudioWorkletProcessor{
 constructor(){super();this.buf=[];this.sum=0;this.count=0;this.phase=0}
 process(inputs){
  const a=inputs[0]?.[0];
  if(a){
   for(let i=0;i<a.length;i++){
    this.sum+=a[i];this.count++;this.phase+=16000;
    if(this.phase>=sampleRate){
     this.phase-=sampleRate;
     // Boxcar decimation to 16 kHz: averaging the samples in each output period works as a cheap anti-alias filter
     // (plain decimation aliases high frequencies into the speech band and hurts recognition).
     const v=this.count?this.sum/this.count:0;
     this.buf.push(Math.max(-1,Math.min(1,v)));
     this.sum=0;this.count=0;
     if(this.buf.length===1600){
      const buffer=new ArrayBuffer(3200),view=new DataView(buffer);
      this.buf.forEach((x,j)=>view.setInt16(j*2,x<0?x*32768:x*32767,true));
      this.port.postMessage(buffer,[buffer]);
      this.buf=[];
     }
    }
   }
  }
  return true;
 }
}
registerProcessor('pcm',PCM);
