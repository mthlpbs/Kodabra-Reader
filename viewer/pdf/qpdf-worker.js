// Classic Web Worker running @neslinesli93/qpdf-wasm so PDF encryption/decryption never blocks the UI.
importScripts(new URL('../../lib/qpdf/qpdf.js', self.location.href).href);

self.onmessage = async (event) => {
  const { job, bytes } = event.data || {};
  const errors = [];
  let qpdf = null;
  try {
    qpdf = await Module({
      locateFile: (file) => new URL('../../lib/qpdf/' + file, self.location.href).href,
      noInitialRun: true,
      print: () => {},
      printErr: (line) => errors.push(String(line)),
    });
    qpdf.FS.writeFile('/in.pdf', new Uint8Array(bytes));
    qpdf.FS.writeFile('/job.json', JSON.stringify(job));
    let code = 0;
    try {
      code = qpdf.callMain(['--job-json-file=/job.json']);
    } catch (err) {
      if (typeof err?.status === 'number') code = err.status;
      else throw err;
    }
    let out = null;
    try {
      const data = qpdf.FS.readFile('/out.pdf');
      if (data?.length) out = data.slice().buffer;
    } catch { /* no output written when password is wrong or job failed */ }
    if (out) self.postMessage({ code, errors, out }, [out]);
    else self.postMessage({ code, errors, out: null });
  } catch (err) {
    self.postMessage({ code: -1, errors: [...errors, err?.message || String(err)], out: null });
  }
};
