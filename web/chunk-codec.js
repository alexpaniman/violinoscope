// The portable format is always gzip-compressed JSON. An oversized part
// can be a single call tree with tens of millions of recorded occurrences.
(function () {
  'use strict';
  const original=new WeakMap();
  async function decode(text) {
    let bytes;
    if (Uint8Array.fromBase64) bytes=Uint8Array.fromBase64(text);
    else {
      const binary=atob(text.trim());
      bytes=new Uint8Array(binary.length);
      for (let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
    }
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }
  // These two functions also run in an offline worker. Numeric rows
  // transfer by ownership, avoiding a second main-thread copy of the tree.
  async function receive({data}) {
    try {
      const chunk=await decode(data), transfers=[];
      for (const tree of chunk.trees) {
        const input=tree.rows, output=new Float64Array(input.length);
        for (let i=0;i<input.length;i++) {
          if (typeof input[i]!=='number') throw Error('A span row must contain numbers.');
          output[i]=input[i];
        }
        tree.rows=output;
        transfers.push(output.buffer);
      }
      postMessage({chunk},transfers);
    } catch (error) {postMessage({error:error.message});}
  }
  async function offThread(text) {
    const source=new Blob([decode.toString(),'\nonmessage=',receive.toString()],{type:'text/javascript'});
    const url=URL.createObjectURL(source);
    let worker;
    try {
      worker=new Worker(url);
      return await new Promise((resolve,reject)=>{
        worker.onmessage=({data})=>resolve(data);
        worker.onerror=e=>{e.preventDefault();reject(Error(e.message));};
        worker.postMessage(text);
      });
    } finally {
      worker?.terminate();
      URL.revokeObjectURL(url);
    }
  }
  async function read(element) {
    const text=element.textContent;
    if (!element.hasAttribute('data-gzip')) return JSON.parse(text);
    if (text.length<4*1024*1024) return decode(text);
    // Some local file viewers disable blob workers. The same decoder
    // runs on the main thread if a worker cannot be started.
    const result=await offThread(text).catch(()=>null);
    if (result?.error) throw Error(result.error);
    const chunk=result?.chunk ?? await decode(text);
    // A typed row table must never be serialized as a JSON object.
    // Preserve the immutable source for exact, bounded-memory re-export.
    original.set(chunk,new Blob([text]));
    return chunk;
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
  window.TX.chunkCodec={read,compressed};
})();
