// The portable format is always gzip-compressed JSON. An oversized part
// can be a single call tree with tens of millions of recorded occurrences.
(function () {
  'use strict';
  const original=new WeakMap(), pending=new WeakMap();
  async function decode(text) {
    let bytes;
    if (Uint8Array.fromBase64) bytes=Uint8Array.fromBase64(text);
    else {
      const binary=atob(text.trim());
      bytes=new Uint8Array(binary.length);
      for (let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
    }
    // Keep the bytes in the worker. On a file: page WebKit can reject
    // even the internal blob URL created by Blob.stream() in a worker.
    const stream=new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }
  // decode and receive also run in an offline worker. Transfer one buffer
  // per part. Fractions and times outside the signed range keep all bits.
  async function receive({data}) {
    try {
      const chunk=await decode(data);
      let size=0, Values=Int32Array;
      for (const {rows} of chunk.trees) {
        size+=rows.length;
        for (let i=0;i<rows.length;i++) {
          const value=rows[i];
          if (typeof value!=='number') throw Error('A span row must contain numbers.');
          if ((value|0)!==value) Values=Float64Array;
        }
      }
      const values=new Values(size);
      let at=0;
      for (const tree of chunk.trees) {
        const end=at+tree.rows.length;
        values.set(tree.rows,at);
        tree.rows=values.subarray(at,end);
        at=end;
      }
      postMessage({chunk},[values.buffer]);
    } catch (error) {postMessage({error:error.message});}
  }
  function start() {
    const source=new Blob([decode.toString(),'\nonmessage=',receive.toString()],{type:'text/javascript'});
    const url=URL.createObjectURL(source);
    try {return new Worker(url);} finally {URL.revokeObjectURL(url);}
  }
  // During a long stream reuse the previous decoder. An out-of-order
  // selection may start its own worker, but keep only one idle instance.
  let idle, expiry, disabled=typeof Worker==='undefined';
  async function offThread(text) {
    clearTimeout(expiry);
    const worker=idle ?? start();
    idle=null;
    try {
      const result=await new Promise((resolve,reject)=>{
        worker.onmessage=({data})=>resolve(data);
        worker.onerror=e=>{e.preventDefault();reject(Error(e.message));};
        worker.postMessage(text);
      });
      if (!idle) {
        worker.onmessage=worker.onerror=null;
        idle=worker;
        expiry=setTimeout(()=>{idle.terminate();idle=null;},1000);
      }
      return result;
    } finally {if (worker!==idle) worker.terminate();}
  }
  // Small reports need no worker startup. Longer recordings can decode
  // the next part while the main thread builds the current index.
  const streaming=()=>!disabled && window.TX.chunkCount>=8;
  async function unpack(element) {
    const text=element.textContent;
    if (!element.hasAttribute('data-gzip')) return JSON.parse(text);
    if (!streaming() && text.length<4*1024*1024) return decode(text);
    // Some local file viewers disable blob workers. The same decoder
    // runs on the main thread if a worker cannot be started.
    let result;
    if (!disabled) try {result=await offThread(text);}
    catch (_) {disabled=true;}
    if (result?.error) throw Error(result.error);
    const chunk=result?.chunk ?? await decode(text);
    // A typed row table must never be serialized as a JSON object.
    // Preserve the immutable source for exact, bounded-memory re-export.
    original.set(chunk,new Blob([text]));
    return chunk;
  }
  function read(element) {
    if (!pending.has(element)) {
      const result=unpack(element);
      pending.set(element,result);
      // Speculative reads may fail before the loader asks for this part.
      // Let the regular load path retry and surface the error to the user.
      result.catch(()=>pending.delete(element));
    }
    return pending.get(element);
  }
  async function compressed(chunk) {
    if (original.has(chunk)) return original.get(chunk);
    const stream=new Blob([JSON.stringify(chunk)]).stream().pipeThrough(new CompressionStream('gzip'));
    const bytes=new Uint8Array(await new Response(stream).arrayBuffer());
    if (bytes.toBase64) return bytes.toBase64();
    // Encode whole triples so padding appears only on the last piece.
    const parts=[], size=3*8192;
    for (let at=0;at<bytes.length;at+=size)
      parts.push(btoa(String.fromCharCode(...bytes.subarray(at,at+size))));
    return parts.join('');
  }
  window.TX.chunkCodec={read,compressed,streaming};
})();
