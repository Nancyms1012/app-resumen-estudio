// ===== Asistente de Estudio (Opción A: con IA) =====

// pdf.js necesita saber dónde está su "worker"
if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

const STORAGE_KEY = "asistenteEstudio_v1";

// ----- Elementos del DOM -----
const materiaSelect = document.getElementById("materia-select");
const fileInput = document.getElementById("file-input");
const btnAgregar = document.getElementById("btn-agregar");
const btnGenerar = document.getElementById("btn-generar");
const fileStatus = document.getElementById("file-status");
const fileList = document.getElementById("file-list");
const loading = document.getElementById("loading");
const loadingText = document.getElementById("loading-text");
const errorBox = document.getElementById("error-box");
const contenido = document.getElementById("contenido");
const chkVision = document.getElementById("chk-vision");
const MATERIAS_VISION = ["matematicas", "ciencias"];
const MATERIAS_FORMULAS = MATERIAS_VISION; // estas materias generan además el tab Fórmulas // materias con fórmulas: visión activada por defecto
const MAX_BYTES_PDF = 15 * 1024 * 1024; // límite por archivo PDF leído con visión

const tabs = document.querySelectorAll(".tab");
const panels = document.querySelectorAll(".panel");

const resumenCont = document.getElementById("resumen-cont");
const puntosCont = document.getElementById("puntos-cont");

// Temario / Cobertura
const temarioInput = document.getElementById("temario-input");
const temarioFile = document.getElementById("temario-file");
const btnTemarioFile = document.getElementById("btn-temario-file");
const tabCobertura = document.getElementById("tab-cobertura");
const coberturaResumen = document.getElementById("cobertura-resumen");
const coberturaCont = document.getElementById("cobertura-cont");

// Nube (guardar/leer)
const claveEdicion = document.getElementById("clave-edicion");
const btnGuardarNube = document.getElementById("btn-guardar-nube");
const nubeStatus = document.getElementById("nube-status");

// Último resultado generado/cargado (para poder guardarlo en la nube)
let ultimoResultado = null;
let ultimoNombreArchivo = "";

// Flashcards
const fcEl = document.getElementById("flashcard");
const fcFront = document.getElementById("fc-front");
const fcBack = document.getElementById("fc-back");
const fcCounter = document.getElementById("fc-counter");

// Quiz
const quizForm = document.getElementById("quiz-form");
const quizResult = document.getElementById("quiz-result");
const quizCheck = document.getElementById("quiz-check");
const quizReset = document.getElementById("quiz-reset");

// Estado en memoria
let FLASHCARDS = [];
let PREGUNTAS = []; // lista plana; cada item: { texto, opciones, correcta, grupo }
let fcIndex = 0;
let archivos = []; // lista propia que ACUMULA archivos de distintas carpetas

// ===================================================================
//  Lista de archivos acumulados (Opción C)
// ===================================================================
// Al hacer clic en "Agregar", abrimos el selector de archivos.
btnAgregar.addEventListener("click", () => fileInput.click());

// Cada vez que se eligen archivos, se SUMAN a la lista (evitando duplicados por nombre+tamaño).
fileInput.addEventListener("change", () => {
  const nuevos = Array.from(fileInput.files || []);
  nuevos.forEach(f => {
    const yaEsta = archivos.some(a => a.name === f.name && a.size === f.size);
    if (!yaEsta) archivos.push(f);
  });
  fileInput.value = ""; // permite volver a elegir el mismo archivo si hiciera falta
  renderListaArchivos();
});

function renderListaArchivos() {
  fileList.innerHTML = "";
  archivos.forEach((f, i) => {
    const li = document.createElement("li");
    li.className = "file-item";
    const nombre = document.createElement("span");
    nombre.textContent = "📄 " + f.name;
    const quitar = document.createElement("button");
    quitar.className = "file-remove";
    quitar.type = "button";
    quitar.textContent = "✖";
    quitar.title = "Quitar";
    quitar.addEventListener("click", () => {
      archivos.splice(i, 1);
      renderListaArchivos();
    });
    li.appendChild(nombre);
    li.appendChild(quitar);
    fileList.appendChild(li);
  });
}

// Cargar el temario desde un archivo (se vuelca en el textarea).
btnTemarioFile.addEventListener("click", () => temarioFile.click());
temarioFile.addEventListener("change", async () => {
  const f = temarioFile.files[0];
  if (!f) return;
  try {
    const t = await extraerTexto(f);
    temarioInput.value = (t || "").trim();
  } catch (e) {
    mostrarError("No se pudo leer el temario: " + e.message);
  }
  temarioFile.value = "";
});

// ===================================================================
//  Navegación de tabs
// ===================================================================
tabs.forEach(tab => {
  tab.addEventListener("click", () => {
    tabs.forEach(t => t.classList.remove("active"));
    panels.forEach(p => p.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById("panel-" + tab.dataset.tab).classList.add("active");
  });
});

// ===================================================================
//  Utilidades de UI
// ===================================================================
function mostrarError(msg) {
  errorBox.hidden = false;
  errorBox.textContent = "⚠️ " + msg;
}
function limpiarError() {
  errorBox.hidden = true;
  errorBox.textContent = "";
}
function mostrarCarga(texto) {
  loading.hidden = false;
  loadingText.textContent = texto || "Procesando…";
}
function ocultarCarga() {
  loading.hidden = true;
}

// ===================================================================
//  Extracción de texto según el tipo de archivo
// ===================================================================
async function extraerTexto(file) {
  const nombre = file.name.toLowerCase();

  if (nombre.endsWith(".txt")) {
    return await file.text();
  }

  if (nombre.endsWith(".pdf")) {
    if (!window.pdfjsLib) throw new Error("No se pudo cargar el lector de PDF.");
    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
    let texto = "";
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      texto += content.items.map(it => it.str).join(" ") + "\n";
    }
    return texto;
  }

  if (nombre.endsWith(".docx")) {
    if (!window.mammoth) throw new Error("No se pudo cargar el lector de Word.");
    const buffer = await file.arrayBuffer();
    const res = await mammoth.extractRawText({ arrayBuffer: buffer });
    return res.value;
  }

  throw new Error("Formato no soportado. Usa PDF, Word (.docx) o texto (.txt).");
}

// ===================================================================
//  Llamada a la Function que usa Gemini
// ===================================================================
// Lee un archivo como base64 (sin el prefijo "data:...").
function archivoABase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(",")[1] || "");
    fr.onerror = () => reject(new Error("No se pudo leer " + file.name));
    fr.readAsDataURL(file);
  });
}

// Fórmulas: la IA las escribe en LaTeX entre $...$ y aquí se dibujan con KaTeX.
let renderMathPendiente = false;
function renderMatematicas() {
  if (renderMathPendiente || typeof renderMathInElement !== "function") return;
  renderMathPendiente = true;
  setTimeout(() => {
    renderMathPendiente = false;
    try {
      renderMathInElement(document.getElementById("contenido"), {
        delimiters: [{ left: "$$", right: "$$", display: true }, { left: "$", right: "$", display: false }],
        throwOnError: false
      });
    } catch (e) { /* si KaTeX falla, se queda el texto con $ */ }
  }, 60);
}
new MutationObserver(renderMatematicas).observe(contenido, { childList: true, subtree: true, characterData: true });

// Una llamada a la Function (una "tarea" chica). Lanza Error con el motivo real si falla.
// El servidor responde en flujo (con espacios de relleno) y manda el JSON al final; los errores traen "_status".
async function llamarTarea(cuerpo) {
  let resp;
  try {
    resp = await fetch("/api/generar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo)
    });
  } catch (e) {
    throw new Error("Sin conexión con el servidor. Revisa tu internet e intenta de nuevo.");
  }

  const raw = await resp.text();
  let data = {};
  try { data = JSON.parse(raw); } catch { /* la respuesta no fue JSON */ }

  const estado = data._status || (resp.ok ? 200 : resp.status);
  if (estado !== 200 || (data.error && !data.tarea)) {
    let msg = data.error || ("Error al generar (HTTP " + estado + ").");
    if (data.detalle) msg += " (" + data.detalle + ")";
    else if (!data.error) {
      msg = "La IA está sobrecargada en este momento (error " + estado +
        "). Espera unos segundos e intenta de nuevo.";
    }
    if (estado === 429 && data.reintentarEn > 120) {
      const h = Math.round(data.reintentarEn / 360) / 10;
      msg = "Se agotó la cuota gratuita de la IA (Gemini). Podrás generar de nuevo en unas " + h + " horas, " +
        "o puedes activar la facturación de la API key en Google AI Studio para quitar el límite." +
        (data.detalle ? " (" + data.detalle + ")" : "");
    }
    const err = new Error(msg);
    err.espera = data.reintentarEn || 0;
    err.estado = estado;
    throw err;
  }
  return data;
}

// Reintenta si la IA falló por sobrecarga o por su límite por minuto (espera lo que ella pida).
async function conReintento(fn) {
  let ultimo;
  for (let intento = 1; intento <= 4; intento++) {
    try { return await fn(); }
    catch (e) {
      ultimo = e;
      if (intento === 4 || e.estado === 400 || e.estado === 413 || e.espera > 120) break; // cuota diaria: no sirve esperar
      const seg = e.espera ? Math.min(e.espera + 3, 70) : 4 * intento;
      for (let t = seg; t > 0; t--) {
        if (e.espera) mostrarCarga("⏳ La IA pidió una pausa (límite por minuto). Reintentando en " + t + " s…");
        await new Promise(r => setTimeout(r, 1000));
      }
    }
  }
  throw ultimo;
}

// Devuelve solo los documentos que parecen un examen o práctica (por el nombre del archivo).
function textoDeExamenes(texto) {
  const re = /===== DOCUMENTO: (.*?) =====\n/g;
  const marcas = [];
  let m;
  while ((m = re.exec(texto))) marcas.push({ nombre: m[1], ini: m.index });
  const out = [];
  marcas.forEach((d, i) => {
    const fin = i + 1 < marcas.length ? marcas[i + 1].ini : texto.length;
    if (/pr[aá]ctica|examen|prueba|simulacro/i.test(d.nombre)) out.push(texto.slice(d.ini, fin));
  });
  return out.join("\n\n");
}

const RE_EXAMEN = /pr[aá]ctica|examen|prueba|simulacro/i;
const MAX_BYTES_LOTE = 8 * 1024 * 1024;    // peso máximo de PDF por llamada a la IA (con varios archivos se hacen lotes)
const MAX_ARCHIVOS_LOTE = 3;

// Une los PDF en lotes de ~12 MB / 5 archivos para que cada llamada a la IA sea manejable.
function armarLotes(files, textoCombinado) {
  const lotes = [];
  if (textoCombinado) lotes.push({ texto: textoCombinado, files: [] });
  let cur = [], peso = 0;
  files.forEach(f => {
    if (cur.length && (peso + f.size > MAX_BYTES_LOTE || cur.length >= MAX_ARCHIVOS_LOTE)) {
      lotes.push({ texto: "", files: cur }); cur = []; peso = 0;
    }
    cur.push(f); peso += f.size;
  });
  if (cur.length) lotes.push({ texto: "", files: cur });
  return lotes;
}
async function pdfsDeLote(files) {
  const out = [];
  for (const f of files) out.push({ nombre: f.name, data: await archivoABase64(f) });
  return out;
}
const rangoEstado = { cubierto: 2, parcial: 1, no: 0 };
function normEstado(e) {
  const s = String(e || "").toLowerCase();
  return s.startsWith("cub") ? "cubierto" : s.startsWith("par") ? "parcial" : "no";
}

// Genera el contenido en varias llamadas chicas (resumen, preguntas nuevas, fórmulas, preguntas del
// examen por tandas y cobertura). Con muchos archivos se procesa por lotes y se juntan los resultados.
async function generarConIA(lotes, materia, temario, conFormulas, examenPdfs) {
  const r = { resumen: "", puntos: [], flashcards: [], preguntasExamen: [], preguntasNuevas: [], cobertura: [], formulas: [], meta: null, avisos: [] };
  const multi = lotes.length > 1;
  const examenTxt = lotes.map(l => textoDeExamenes(l.texto)).filter(Boolean).join("\n\n");
  const hayExamen = !!examenTxt || examenPdfs.length > 0;
  const porLote = 2 + (conFormulas ? 1 : 0) + (temario ? 1 : 0);
  const pasos = porLote * lotes.length + (hayExamen ? 1 : 0);
  let n = 0, exitos = 0;
  const paso = (t, etiqueta) => mostrarCarga("🤖 Paso " + (++n) + " de " + pasos + (etiqueta || "") + ": " + t + "…");
  const cobMap = {}, formVistas = new Set();
  let totalChars = 0;

  for (let i = 0; i < lotes.length; i++) {
    const lote = lotes[i];
    const et = multi ? " (lote " + (i + 1) + " de " + lotes.length + ")" : "";
    const nombresLote = lote.files.map(f => f.name);
    let pdfs;
    try {
      pdfs = await pdfsDeLote(lote.files);
    } catch (e) {
      r.avisos.push("No se pudo leer un lote de archivos: " + e.message);
      n += porLote;
      continue;
    }
    const texto = lote.texto;
    const cuerpo = (t, extra) => Object.assign({ tarea: t, texto, materia, pdfs }, extra || {});

    // 1) Resumen, puntos clave y flashcards.
    paso("generando resumen, puntos clave y flashcards", et);
    try {
      const base = await conReintento(() => llamarTarea(cuerpo("base")));
      if (!base.resumen && !(base.puntos || []).length) throw new Error("respuesta vacía de la IA");
      const cab = multi && nombresLote.length ? "ARCHIVOS: " + nombresLote.join(", ").toUpperCase().slice(0, 80) + "\n\n" : "";
      r.resumen += (r.resumen ? "\n\n" : "") + cab + (base.resumen || "");
      r.puntos = r.puntos.concat(base.puntos || []);
      r.flashcards = r.flashcards.concat(base.flashcards || []);
      if (base.meta) totalChars += base.meta.totalCaracteres || 0;
      exitos++;
    } catch (e) {
      r.avisos.push("Falló el resumen" + et + ": " + e.message);
    }

    // 2) Preguntas nuevas de práctica.
    paso("creando preguntas nuevas de práctica", et);
    try {
      const x = await conReintento(() => llamarTarea(cuerpo("nuevas", { cantidad: multi ? "8 a 10" : "15 a 20" })));
      r.preguntasNuevas = r.preguntasNuevas.concat(x.preguntasNuevas || []);
    } catch (e) {
      r.avisos.push("No se pudieron crear las preguntas nuevas" + et + ": " + e.message);
    }

    // 2b) Formulario (solo Matemáticas y Ciencias).
    if (conFormulas) {
      paso("armando el formulario de fórmulas", et);
      try {
        const x = await conReintento(() => llamarTarea(cuerpo("formulas")));
        (x.formulas || []).forEach(f => {
          const k = limpiarLatex(f.formula).replace(/\s+/g, "");
          if (k && !formVistas.has(k)) { formVistas.add(k); r.formulas.push(f); }
        });
      } catch (e) {
        r.avisos.push("No se pudo armar el formulario de fórmulas" + et + ": " + e.message);
      }
    }

    // 4) Cobertura del temario (por lote; al final se queda el mejor estado de cada tema).
    if (temario) {
      paso("comparando con el temario", et);
      try {
        const x = await conReintento(() => llamarTarea(cuerpo("cobertura", { temario })));
        (x.cobertura || []).forEach(c => {
          if (!c || !c.tema) return;
          const k = String(c.tema).trim().toLowerCase();
          const est = normEstado(c.estado);
          if (!cobMap[k] || rangoEstado[est] > rangoEstado[normEstado(cobMap[k].estado)]) cobMap[k] = c;
          else if (!cobMap[k].orden) cobMap[k].orden = 1;
        });
        if (!r.cobertura.length) r.cobertura = (x.cobertura || []).filter(c => c && c.tema); // conserva el orden del temario
      } catch (e) {
        r.avisos.push("No se pudo comparar con el temario" + et + ": " + e.message);
      }
    }
  }

  if (exitos === 0) {
    throw new Error("La IA no pudo generar el resumen. " + (r.avisos[0] || "Intenta de nuevo o con menos archivos."));
  }
  if (r.cobertura.length) {
    r.cobertura = r.cobertura.map(c => cobMap[String(c.tema).trim().toLowerCase()] || c);
  }
  if (conFormulas && !r.formulas.length) {
    r.avisos.push("La IA no encontró fórmulas en el material" +
      (lotes.some(l => l.files.length) ? "." : ". Si tu PDF trae las fórmulas como imagen, marca \"Leer los PDF con visión de la IA\" y genera de nuevo."));
  }
  r.meta = { totalCaracteres: totalChars, caracteresProcesados: totalChars, recortado: false };

  // 3) Preguntas del examen, copiadas por tandas de 20.
  if (hayExamen) {
    paso("copiando las preguntas del examen");
    const porNumero = {};
    let maxNum = 0;
    try {
      const pesoExamen = examenPdfs.reduce((a, f) => a + f.size, 0);
      if (pesoExamen > 18 * 1024 * 1024) throw new Error("los PDF del examen pesan " + (pesoExamen / 1048576).toFixed(1) + " MB (máximo 18 MB)");
      const pdfsExamen = await pdfsDeLote(examenPdfs);
      const pedir = async (desde, hasta) => {
        const x = await conReintento(() => llamarTarea({ tarea: "examen", texto: examenTxt, materia, desde, hasta, pdfs: pdfsExamen }));
        let ultimo = 0;
        (x.preguntasExamen || []).forEach(p => {
          const num = parseInt(p.numero, 10);
          if (!num || !p.texto) return;
          porNumero[num] = p;
          ultimo = Math.max(ultimo, num);
        });
        maxNum = Math.max(maxNum, ultimo);
        return ultimo;
      };
      for (let desde = 1; desde <= 120; desde += 20) {
        mostrarCarga("🤖 Paso " + n + " de " + pasos + ": copiando preguntas del examen (" + desde + " a " + (desde + 19) + ")…");
        const ultimo = await pedir(desde, desde + 19);
        if (ultimo < desde + 19) break; // llegó al final del examen
      }
      const faltan = [];
      for (let i = 1; i <= maxNum; i++) if (!porNumero[i]) faltan.push(i);
      if (faltan.length) {
        mostrarCarga("🤖 Paso " + n + " de " + pasos + ": completando preguntas del examen que faltaron…");
        await pedir(faltan[0], faltan[faltan.length - 1]);
      }
      const aun = [];
      for (let i = 1; i <= maxNum; i++) if (!porNumero[i]) aun.push(i);
      if (aun.length) r.avisos.push("Del examen faltaron las preguntas: " + aun.join(", ") + ".");
    } catch (e) {
      r.avisos.push("No se pudieron copiar todas las preguntas del examen: " + e.message);
    }
    r.preguntasExamen = Object.keys(porNumero).map(Number).sort((a, b) => a - b).map(k => porNumero[k]);
  }
  return r;
}

// Lee los archivos: los PDF (con visión) quedan para enviarse por lotes y el resto se convierte en texto.
async function prepararArchivos(files) {
  const partes = [];
  const pdfFiles = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (chkVision.checked && f.name.toLowerCase().endsWith(".pdf")) {
      if (f.size > MAX_BYTES_PDF) {
        throw new Error("«" + f.name + "» pesa " + (f.size / 1048576).toFixed(1) + " MB y con visión el máximo por archivo es 15 MB. " +
          "Divídelo por unidades.");
      }
      pdfFiles.push(f);
      continue;
    }
    mostrarCarga("📖 Leyendo archivo " + (i + 1) + " de " + files.length + ": " + f.name + "…");
    const t = await extraerTexto(f);
    if (t && t.trim().length >= 20) {
      partes.push("===== DOCUMENTO: " + f.name + " =====\n" + t.trim());
    }
  }
  if (partes.length === 0 && pdfFiles.length === 0) {
    throw new Error("No se pudo extraer texto de los archivos (¿son PDF escaneados como imagen? Marca \"Leer los PDF con visión de la IA\").");
  }
  return {
    lotes: armarLotes(pdfFiles, partes.join("\n\n")),
    examenPdfs: pdfFiles.filter(f => RE_EXAMEN.test(f.name)),
    pdfFiles,
    nombres: files.map(f => f.name).join(", ")
  };
}

// ===================================================================
//  Botón Generar
// ===================================================================
btnGenerar.addEventListener("click", async () => {
  limpiarError();
  const files = archivos.slice();
  if (files.length === 0) {
    mostrarError("Primero agrega uno o varios archivos (PDF, Word o texto).");
    return;
  }

  const materiaValor = materiaSelect.value;
  const materiaTexto = materiaSelect.options[materiaSelect.selectedIndex].text;

  try {
    btnGenerar.disabled = true;
    contenido.style.display = "none";

    const { lotes, examenPdfs, pdfFiles, nombres } = await prepararArchivos(files);

    const temario = (temarioInput.value || "").trim();

    mostrarCarga("🤖 Generando con IA…");
    const resultado = await generarConIA(lotes, materiaTexto, temario, MATERIAS_FORMULAS.includes(materiaValor), examenPdfs);

    aplicarResultado(resultado);
    guardar(materiaValor, nombres, resultado);
    ultimoResultado = resultado;
    ultimoNombreArchivo = nombres;

    let estado = "✅ Generado a partir de: " + nombres;
    if (pdfFiles.length) estado += " · " + pdfFiles.length + " PDF leído(s) con visión de la IA" + (lotes.length > 1 ? " en " + lotes.length + " lotes" : "") + ".";
    if (resultado.meta && resultado.meta.totalCaracteres > 0) {
      const m = resultado.meta;
      const procesados = (m.caracteresProcesados || 0).toLocaleString("es-CR");
      const total = (m.totalCaracteres || 0).toLocaleString("es-CR");
      if (m.recortado) {
        estado += " · ⚠️ El texto era muy largo: se procesaron " + procesados +
          " de " + total + " caracteres.";
      } else {
        estado += " · Se procesó el documento completo (" + total + " caracteres).";
      }
    }
    const nExamen = (resultado.preguntasExamen || []).length;
    const nNuevas = (resultado.preguntasNuevas || []).length;
    estado += " · Preguntas: " + nExamen + " del examen + " + nNuevas + " nuevas.";
    if ((resultado.avisos || []).length) estado += " ⚠ " + resultado.avisos.join(" ");
    fileStatus.textContent = estado;

    ocultarCarga();
    contenido.style.display = "";
  } catch (e) {
    ocultarCarga();
    mostrarError(e.message);
  } finally {
    btnGenerar.disabled = false;
  }
});

// ===================================================================
//  Aplicar y renderizar el resultado en los tabs
// ===================================================================
function aplicarResultado(r) {
  // Resumen: cada bloque separado por saltos de línea. Si una línea parece un
  // subtítulo (corta y en MAYÚSCULAS, o termina en ':'), la mostramos como encabezado.
  const bloques = (r.resumen || "").split(/\n{2,}|\n/).map(p => p.trim()).filter(Boolean);
  if (bloques.length) {
    resumenCont.innerHTML = bloques.map(b => {
      const esSubtitulo =
        (b.length < 90 && (b === b.toUpperCase()) && /[A-ZÁÉÍÓÚÑ]/.test(b)) ||
        (b.length < 70 && b.endsWith(":"));
      return esSubtitulo
        ? "<h3 class='resumen-sub'>" + escapar(b.replace(/:$/, "")) + "</h3>"
        : "<p>" + escapar(b) + "</p>";
    }).join("");
  } else {
    resumenCont.innerHTML = "<p>Sin resumen.</p>";
  }

  // Puntos clave
  puntosCont.innerHTML = "";
  (r.puntos || []).forEach(bloque => {
    const div = document.createElement("div");
    div.className = "card";
    const items = (bloque.items || []).map(it => "<li>" + escapar(it) + "</li>").join("");
    div.innerHTML = "<h3>" + escapar(bloque.titulo || "") + "</h3><ul>" + items + "</ul>";
    puntosCont.appendChild(div);
  });

  // Flashcards
  FLASHCARDS = (r.flashcards || []).filter(f => f && f.q && f.a);
  fcIndex = 0;
  renderFlashcard();

  // Preguntas: dos grupos (del examen y nuevas). Compatibilidad con formato viejo 'preguntas'.
  const valida = p => p && p.texto && Array.isArray(p.opciones) && p.opciones.length >= 2;
  const examen = (r.preguntasExamen || []).filter(valida).map(p => ({ ...p, grupo: "examen" }));
  let nuevas = (r.preguntasNuevas || []).filter(valida).map(p => ({ ...p, grupo: "nuevas" }));
  if (nuevas.length === 0 && Array.isArray(r.preguntas)) {
    nuevas = r.preguntas.filter(valida).map(p => ({ ...p, grupo: "nuevas" }));
  }
  PREGUNTAS = examen.concat(nuevas);
  renderQuiz();

  // Cobertura del temario (solo si hay datos)
  renderCobertura(r.cobertura || []);

  // Formulario de fórmulas (solo si hay datos)
  renderFormulas(r.formulas || []);

  // Volver al primer tab
  tabs.forEach(t => t.classList.remove("active"));
  panels.forEach(p => p.classList.remove("active"));
  tabs[0].classList.add("active");
  document.getElementById("panel-resumen").classList.add("active");
}

function escapar(s) {
  const d = document.createElement("div");
  d.textContent = String(s);
  return d.innerHTML;
}

// ===================================================================
//  Fórmulas (Matemáticas y Ciencias)
// ===================================================================
let FORMULAS = [];
function limpiarLatex(f) {
  return String(f || "").trim().replace(/^\$+|\$+$/g, "").trim();
}
function renderFormulas(lista) {
  FORMULAS = (lista || []).filter(f => f && f.formula).map(f => ({
    tema: String(f.tema || "General"), nombre: String(f.nombre || ""), formula: limpiarLatex(f.formula),
    variables: String(f.variables || ""), uso: String(f.uso || "")
  }));
  document.getElementById("tab-formulas").hidden = FORMULAS.length === 0;
  pintarFormulas("");
  const buscar = document.getElementById("formulas-buscar");
  if (buscar) buscar.value = "";
}
function pintarFormulas(filtro) {
  const cont = document.getElementById("formulas-cont");
  const q = (filtro || "").trim().toLowerCase();
  const visibles = FORMULAS.filter(f => !q || (f.tema + " " + f.nombre + " " + f.variables + " " + f.uso).toLowerCase().includes(q));
  const porTema = {};
  visibles.forEach(f => { (porTema[f.tema] = porTema[f.tema] || []).push(f); });
  cont.innerHTML = Object.keys(porTema).map(tema =>
    "<div class='card formulas-tema'><h3>" + escapar(tema) + "</h3>" +
    porTema[tema].map(f =>
      "<div class='formula-item'>" +
        (f.nombre ? "<div class='formula-nombre'>" + escapar(f.nombre) + "</div>" : "") +
        "<div class='formula-eq'>$$" + escapar(f.formula) + "$$</div>" +
        (f.variables ? "<div class='formula-var'>" + escapar(f.variables) + "</div>" : "") +
        (f.uso ? "<div class='formula-uso'>" + escapar(f.uso) + "</div>" : "") +
      "</div>").join("") + "</div>").join("") || "<p class='hint'>Sin resultados.</p>";
}
document.getElementById("formulas-buscar").addEventListener("input", e => pintarFormulas(e.target.value));

// ===================================================================
//  Cobertura del temario
// ===================================================================
function renderCobertura(lista) {
  const items = (lista || []).filter(c => c && c.tema);

  // Si no hay temario analizado, ocultamos el tab por completo.
  if (items.length === 0) {
    tabCobertura.hidden = true;
    coberturaResumen.innerHTML = "";
    coberturaCont.innerHTML = "";
    return;
  }
  tabCobertura.hidden = false;

  const norm = e => {
    const s = String(e || "").toLowerCase();
    if (s.startsWith("cub")) return "cubierto";
    if (s.startsWith("par")) return "parcial";
    return "no";
  };

  let nCub = 0, nPar = 0, nNo = 0;
  items.forEach(c => {
    const e = norm(c.estado);
    if (e === "cubierto") nCub++;
    else if (e === "parcial") nPar++;
    else nNo++;
  });

  const total = items.length;
  const pct = Math.round((nCub / total) * 100);
  coberturaResumen.innerHTML =
    "<div class='cob-stats'>" +
    "<span class='cob-pill cob-cubierto'>✅ Cubiertos: " + nCub + "</span>" +
    "<span class='cob-pill cob-parcial'>⚠️ Parciales: " + nPar + "</span>" +
    "<span class='cob-pill cob-no'>❌ No cubiertos: " + nNo + "</span>" +
    "</div>" +
    "<p class='cob-total'>Cobertura completa: <strong>" + nCub + " de " + total +
    " temas (" + pct + "%)</strong></p>";

  coberturaCont.innerHTML = "";
  items.forEach(c => {
    const e = norm(c.estado);
    const icono = e === "cubierto" ? "✅" : (e === "parcial" ? "⚠️" : "❌");
    const div = document.createElement("div");
    div.className = "cob-item cob-" + e;
    div.innerHTML =
      "<span class='cob-icono'>" + icono + "</span>" +
      "<span class='cob-tema'>" + escapar(c.tema) +
      (c.nota ? "<small class='cob-nota'>" + escapar(c.nota) + "</small>" : "") +
      "</span>";
    coberturaCont.appendChild(div);
  });
}

// ===================================================================
//  Flashcards
// ===================================================================
function renderFlashcard() {
  fcEl.classList.remove("flipped");
  if (FLASHCARDS.length === 0) {
    fcFront.textContent = "Aún no hay flashcards.";
    fcBack.textContent = "";
    fcCounter.textContent = "0 / 0";
    return;
  }
  fcFront.textContent = FLASHCARDS[fcIndex].q;
  fcBack.textContent = FLASHCARDS[fcIndex].a;
  fcCounter.textContent = (fcIndex + 1) + " / " + FLASHCARDS.length;
}

fcEl.addEventListener("click", () => {
  if (FLASHCARDS.length) fcEl.classList.toggle("flipped");
});
document.getElementById("fc-next").addEventListener("click", () => {
  if (!FLASHCARDS.length) return;
  fcIndex = (fcIndex + 1) % FLASHCARDS.length;
  renderFlashcard();
});
document.getElementById("fc-prev").addEventListener("click", () => {
  if (!FLASHCARDS.length) return;
  fcIndex = (fcIndex - 1 + FLASHCARDS.length) % FLASHCARDS.length;
  renderFlashcard();
});

// ===================================================================
//  Quiz
// ===================================================================
function renderQuiz() {
  quizForm.innerHTML = "";
  quizResult.hidden = true;

  if (PREGUNTAS.length === 0) {
    quizForm.innerHTML = "<p class='hint'>Aún no hay preguntas.</p>";
    return;
  }

  let grupoActual = null;
  PREGUNTAS.forEach((p, i) => {
    // Inserta un subtítulo cuando cambia el grupo.
    if (p.grupo !== grupoActual) {
      grupoActual = p.grupo;
      const sub = document.createElement("h3");
      sub.className = "grupo-subtitulo";
      sub.textContent = grupoActual === "examen"
        ? "📋 Del examen"
        : "✨ Nuevas de práctica";
      quizForm.appendChild(sub);
    }

    const div = document.createElement("div");
    div.className = "pregunta";
    div.dataset.index = i;

    const texto = document.createElement("div");
    texto.className = "pregunta-texto";
    texto.textContent = (i + 1) + ") " + p.texto;
    div.appendChild(texto);

    p.opciones.forEach((op, j) => {
      const label = document.createElement("label");
      label.className = "opcion";
      const letra = String.fromCharCode(65 + j);
      label.innerHTML = '<input type="radio" name="p' + i + '" value="' + j + '"> ' +
        "<strong>" + letra + ")</strong> " + escapar(op);
      div.appendChild(label);
    });

    quizForm.appendChild(div);
  });
}

quizCheck.addEventListener("click", () => {
  if (!PREGUNTAS.length) return;
  let correctas = 0;
  let contestadas = 0;

  PREGUNTAS.forEach((p, i) => {
    const preguntaDiv = quizForm.querySelector('.pregunta[data-index="' + i + '"]');
    const opciones = preguntaDiv.querySelectorAll(".opcion");
    opciones.forEach(o => o.classList.remove("correcta", "incorrecta"));

    const seleccion = quizForm.querySelector('input[name="p' + i + '"]:checked');
    const correcta = typeof p.correcta === "number" ? p.correcta : 0;

    if (opciones[correcta]) opciones[correcta].classList.add("correcta");

    if (seleccion) {
      contestadas++;
      const elegida = parseInt(seleccion.value, 10);
      if (elegida === correcta) correctas++;
      else if (opciones[elegida]) opciones[elegida].classList.add("incorrecta");
    }
  });

  const total = PREGUNTAS.length;
  const nota = Math.round((correctas / total) * 100);
  const emoji = nota >= 70 ? "🎉" : (nota >= 50 ? "💪" : "📚");
  quizResult.hidden = false;
  quizResult.textContent = emoji + " Obtuviste " + correctas + " de " + total +
    " correctas (" + nota + "%). " +
    (contestadas < total ? "Dejaste " + (total - contestadas) + " sin responder." : "");
});

quizReset.addEventListener("click", renderQuiz);

// ===================================================================
//  Nube: guardar (con clave) y leer (abierto)
// ===================================================================
btnGuardarNube.addEventListener("click", async () => {
  nubeStatus.textContent = "";
  nubeStatus.className = "nube-status";

  if (!ultimoResultado) {
    nubeStatus.textContent = "⚠️ Primero genera el contenido y luego guárdalo en la nube.";
    nubeStatus.classList.add("nube-error");
    return;
  }
  const clave = (claveEdicion.value || "").trim();
  if (!clave) {
    nubeStatus.textContent = "⚠️ Escribe tu clave de edición para guardar.";
    nubeStatus.classList.add("nube-error");
    return;
  }

  try {
    btnGuardarNube.disabled = true;
    nubeStatus.textContent = "☁️ Guardando en la nube…";
    const resp = await fetch("/api/contenido", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clave: clave,
        materia: materiaSelect.value,
        resultado: ultimoResultado,
        temario: (temarioInput.value || "").trim(),
        nombreArchivo: ultimoNombreArchivo
      })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || "No se pudo guardar en la nube.");
    }
    nubeStatus.textContent = "✅ Guardado en la nube. El estudiante ya puede verlo al entrar y elegir esta materia.";
    nubeStatus.classList.add("nube-ok");
  } catch (e) {
    nubeStatus.textContent = "⚠️ " + e.message;
    nubeStatus.classList.add("nube-error");
  } finally {
    btnGuardarNube.disabled = false;
  }
});

// Intenta cargar el contenido de una materia desde la nube. Devuelve el registro o null.
async function cargarDeNube(materia) {
  try {
    const resp = await fetch("/api/contenido?materia=" + encodeURIComponent(materia));
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data && data.existe && data.resultado) {
      return { resultado: data.resultado, temario: data.temario || "", nombreArchivo: data.nombreArchivo || "" };
    }
  } catch { /* sin conexión o error: usaremos localStorage */ }
  return null;
}

// Muestra un registro (venga de la nube o de localStorage) en la interfaz.
function mostrarRegistro(reg, origen) {
  aplicarResultado(reg.resultado);
  ultimoResultado = reg.resultado;
  ultimoNombreArchivo = reg.nombreArchivo || "";
  temarioInput.value = reg.temario || "";
  const etiqueta = origen === "nube" ? "☁️ Desde la nube" : "📁 Guardado";
  fileStatus.textContent = etiqueta + (reg.nombreArchivo ? ": " + reg.nombreArchivo : "");
  contenido.style.display = "";
}

// ===================================================================
//  Guardado en localStorage (por materia) — respaldo local
// ===================================================================
function guardar(materia, nombreArchivo, resultado) {
  let store = {};
  try { store = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch { store = {}; }
  store[materia] = {
    nombreArchivo,
    resultado,
    temario: (temarioInput.value || "").trim(),
    fecha: new Date().toISOString()
  };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)); } catch { /* cuota llena, ignorar */ }
}

function cargarGuardado(materia) {
  let store = {};
  try { store = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch { store = {}; }
  return store[materia] || null;
}

// Carga el contenido de una materia: primero intenta la NUBE, luego el respaldo local.
async function cargarMateria(materia) {
  // Reset visual mientras carga
  ultimoResultado = null;
  ultimoNombreArchivo = "";
  temarioInput.value = "";
  contenido.style.display = "none";
  fileStatus.textContent = "☁️ Buscando contenido guardado…";

  const nube = await cargarDeNube(materia);
  if (nube) {
    mostrarRegistro(nube, "nube");
    return;
  }

  const local = cargarGuardado(materia);
  if (local) {
    mostrarRegistro(local, "local");
    return;
  }

  // Nada guardado
  fileStatus.textContent = "";
  contenido.style.display = "none";
}

// Al cambiar de materia.
chkVision.checked = MATERIAS_VISION.includes(materiaSelect.value);
materiaSelect.addEventListener("change", async () => {
  chkVision.checked = MATERIAS_VISION.includes(materiaSelect.value);
  limpiarError();
  nubeStatus.textContent = "";
  fileInput.value = "";
  archivos = [];
  renderListaArchivos();
  await cargarMateria(materiaSelect.value);
});

// ===================================================================
//  Inicio: cargar la materia inicial (nube o respaldo local)
// ===================================================================
cargarMateria(materiaSelect.value);


// ===================================================================
//  Solo fórmulas: agrega el tab Fórmulas al contenido ya generado, sin rehacer lo demás
// ===================================================================
const btnSoloFormulas = document.getElementById("btn-solo-formulas");
function actualizarBotonFormulas() {
  btnSoloFormulas.hidden = !MATERIAS_FORMULAS.includes(materiaSelect.value);
}
materiaSelect.addEventListener("change", actualizarBotonFormulas);
actualizarBotonFormulas();

btnSoloFormulas.addEventListener("click", async () => {
  limpiarError();
  if (archivos.length === 0) {
    mostrarError("Agrega los archivos de esta materia y vuelve a tocar \"Solo fórmulas\".");
    return;
  }
  const materiaValor = materiaSelect.value;
  const materiaTexto = materiaSelect.options[materiaSelect.selectedIndex].text;
  try {
    btnGenerar.disabled = true;
    btnSoloFormulas.disabled = true;
    const { lotes, nombres } = await prepararArchivos(archivos.slice());
    const vistas = new Set(), formulas = [];
    let fallos = 0;
    for (let i = 0; i < lotes.length; i++) {
      mostrarCarga("🧮 Armando fórmulas (lote " + (i + 1) + " de " + lotes.length + ")…");
      try {
        const pdfs = await pdfsDeLote(lotes[i].files);
        const x = await conReintento(() => llamarTarea({ tarea: "formulas", texto: lotes[i].texto, materia: materiaTexto, pdfs }));
        (x.formulas || []).forEach(f => {
          const k = limpiarLatex(f.formula).replace(/\s+/g, "");
          if (k && !vistas.has(k)) { vistas.add(k); formulas.push(f); }
        });
      } catch (e) { fallos++; }
    }
    ocultarCarga();
    if (!formulas.length) {
      mostrarError(fallos ? "No se pudieron armar las fórmulas (falló la IA en " + fallos + " lote(s)). Intenta de nuevo." :
        "La IA no encontró fórmulas en estos archivos. Revisa que esté marcada la casilla de lectura con visión.");
      return;
    }
    const resultado = Object.assign({ resumen: "", puntos: [], flashcards: [], preguntasExamen: [], preguntasNuevas: [], cobertura: [] },
      ultimoResultado || {}, { formulas });
    ultimoResultado = resultado;
    ultimoNombreArchivo = ultimoNombreArchivo || nombres;
    guardar(materiaValor, ultimoNombreArchivo, resultado);
    aplicarResultado(resultado);
    contenido.style.display = "";
    document.getElementById("tab-formulas").click();
    fileStatus.textContent = "✅ Fórmulas agregadas (" + formulas.length + "). Lo demás quedó igual. Toca «Guardar en la nube» para que tu hijo las vea." +
      (fallos ? " ⚠ Falló la IA en " + fallos + " lote(s): puede faltar alguna fórmula." : "");
  } catch (e) {
    ocultarCarga();
    mostrarError(e.message);
  } finally {
    btnGenerar.disabled = false;
    btnSoloFormulas.disabled = false;
  }
});

// ===================================================================
//  Ver las respuestas correctas sin contestar
// ===================================================================
document.getElementById("quiz-ver-respuestas").addEventListener("click", () => {
  if (!PREGUNTAS.length) return;
  PREGUNTAS.forEach((p, i) => {
    const div = quizForm.querySelector('.pregunta[data-index="' + i + '"]');
    if (!div) return;
    div.querySelectorAll(".opcion").forEach(o => o.classList.remove("correcta", "incorrecta"));
    const c = typeof p.correcta === "number" ? p.correcta : 0;
    const op = div.querySelectorAll(".opcion")[c];
    if (op) op.classList.add("correcta");
    let nota = div.querySelector(".respuesta-nota");
    if (!nota) { nota = document.createElement("div"); nota.className = "respuesta-nota"; div.appendChild(nota); }
    nota.textContent = "✔ Respuesta correcta: " + String.fromCharCode(65 + c);
  });
});
