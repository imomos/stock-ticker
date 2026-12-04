// In-browser OCR for the practice options ticket.
// The screenshot is processed locally and is never sent to this app's server.
// Tesseract.js (the OCR engine) is lazy-loaded from a public CDN, including its
// trained language model — that is engine code, not the user's image.
(function () {
  const CDNS = [
    'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
    'https://unpkg.com/tesseract.js@5.1.1/dist/tesseract.min.js',
  ];
  let workerPromise = null;

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = () => resolve(window.Tesseract);
      s.onerror = () => reject(new Error('Failed to load ' + url));
      document.head.appendChild(s);
    });
  }

  async function loadTesseract() {
    if (window.Tesseract && typeof window.Tesseract.createWorker === 'function') return window.Tesseract;
    let last;
    for (const url of CDNS) {
      try {
        const Tess = await loadScript(url);
        if (Tess && typeof Tess.createWorker === 'function') return Tess;
        last = new Error('Tesseract loaded without createWorker from ' + url);
      } catch (err) {
        last = err;
      }
    }
    throw last || new Error('Could not load the on-device text reader.');
  }

  async function getWorker(onStatus) {
    if (workerPromise) return workerPromise;
    workerPromise = (async () => {
      onStatus?.('Loading text reader…');
      const Tess = await loadTesseract();
      const worker = await Tess.createWorker('eng', 1, {
        logger: (m) => {
          if (m.status === 'recognizing text' && m.progress != null) {
            onStatus?.('Reading screenshot in this browser… ' + Math.round(m.progress * 100) + '%');
          }
        },
      });
      return worker;
    })();
    try {
      return await workerPromise;
    } catch (err) {
      workerPromise = null;
      throw err;
    }
  }

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not open that image.')); };
      img.src = url;
    });
  }

  function preprocess(img, { topRatio = 1 } = {}) {
    const cropH = Math.max(1, Math.round(img.height * topRatio));
    const scale = Math.max(1.5, 1600 / img.width);
    const w = Math.round(img.width * scale);
    const h = Math.round(cropH * scale);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, img.width, cropH, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const px = data.data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    const invert = sum / (px.length / 4) < 128;
    for (let i = 0; i < px.length; i += 4) {
      let y = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      if (invert) y = 255 - y;
      y = Math.max(0, Math.min(255, (y - 128) * 2.3 + 128));
      px[i] = px[i + 1] = px[i + 2] = y;
      px[i + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
    return c;
  }

  async function readTicketImage(file, onStatus) {
    if (!file) throw new Error('No image was selected.');
    const img = await loadImage(file);
    const worker = await getWorker(onStatus);
    onStatus?.('Reading screenshot in this browser (nothing is uploaded)…');
    const tall = img.height / img.width > 1.5;
    const canvases = tall ? [preprocess(img, { topRatio: 0.6 }), preprocess(img, { topRatio: 1 })] : [preprocess(img, { topRatio: 1 })];
    const texts = [];
    for (const c of canvases) {
      const { data } = await worker.recognize(c);
      if (data?.text) texts.push(data.text);
    }
    // Prefer the union so a field found in only one pass is kept.
    const seen = new Set();
    const lines = [];
    for (const t of texts) {
      for (const line of t.split(/\n/)) {
        const key = line.replace(/\s+/g, ' ').trim();
        if (key && !seen.has(key)) { seen.add(key); lines.push(line); }
      }
    }
    return { text: lines.join('\n'), passes: texts };
  }

  window.readTicketImage = readTicketImage;
})();
