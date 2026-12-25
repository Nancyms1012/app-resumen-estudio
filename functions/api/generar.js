// Cloudflare Pages Function: POST /api/generar
// Recibe { tarea, texto, materia, ... } y devuelve una PARTE del contenido generada por Gemini.
// El contenido se pide en varias llamadas chicas (base, nuevas, examen, cobertura) para que cada
// respuesta quepa en el límite de salida y no dé 502. La API key vive como secreto GEMINI_API_KEY (nunca en el frontend).

// Modelos a intentar, en orden. Se usan con el prefijo "models/" (nombre completo
// que devuelve la API). Si uno da error, se prueba el siguiente.
// Solo modelos vigentes (según el diagnóstico /api/diag de la key de Nancy).
const MODELOS = [
  "models/gemini-flash-latest",
  "models/gemini-2.5-flash",
  "models/gemini-3.5-flash",
  // Modelos "lite": menos potentes pero con cupo diario mayor; sirven de respaldo si se agotan los demás.
  "models/gemini-flash-lite-latest",
  "models/gemini-3.1-flash-lite"
];

// Límite de caracteres del texto que enviamos al modelo.
// Gemini flash admite una ventana de contexto muy grande (~1M tokens), así que subimos
// bastante el límite para que quepan documentos largos completos (p. ej. una antología de
// ~416.000 caracteres) combinados con un examen de práctica.
const MAX_CHARS = 900000;

const REINTENTABLES = [429, 500, 502, 503, 504];
const TAREAS = ["base", "nuevas", "examen", "cobertura", "formulas"];

export async function onRequestPost(context) {
  const { request, env } = context;

  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    return json({ error: "Falta configurar GEMINI_API_KEY en Cloudflare." }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Cuerpo inválido. Se esperaba JSON." }, 400);
  }

  const tarea = TAREAS.includes(body && body.tarea) ? body.tarea : "base";
  let texto = (body && body.texto ? String(body.texto) : "").trim();
  const materia = (body && body.materia ? String(body.materia) : "la materia").trim();
  let temario = (body && body.temario ? String(body.temario) : "").trim();
  const desde = Math.max(1, parseInt(body && body.desde, 10) || 1);
  const hasta = Math.max(desde, parseInt(body && body.hasta, 10) || desde + 19);
  const cantidad = String(body && body.cantidad ? body.cantidad : "15 a 20").replace(/[^0-9a ]/g, "").slice(0, 12) || "15 a 20";

  // PDF adjuntos para que la IA los lea con visión (fórmulas, tablas, dibujos).
  const pdfs = (Array.isArray(body && body.pdfs) ? body.pdfs : [])
    .filter(p => p && typeof p.data === "string" && p.data.length > 100)
    .slice(0, 8);
  const bytesPdf = pdfs.reduce((a, p) => a + p.data.length, 0);
  if (bytesPdf > 27000000) {
    return json({ error: "Los PDF pesan demasiado para leerlos con visión (máximo ~20 MB en total). Divide el PDF por unidades." }, 413);
  }

  if (!texto && pdfs.length === 0) {
    return json({ error: "No se recibió texto para procesar." }, 400);
  }

  const totalCaracteres = texto.length;
  let recortado = false;
  if (texto.length > MAX_CHARS) {
    texto = texto.slice(0, MAX_CHARS);
    recortado = true;
  }
  if (temario.length > 20000) temario = temario.slice(0, 20000);

  const prompt = construirPrompt(tarea, texto, materia, temario, desde, hasta, cantidad, pdfs.map(p => String(p.nombre || "documento.pdf")));

  const payload = {
    contents: [{ parts: [{ text: prompt }].concat(pdfs.map(p => ({ inline_data: { mime_type: "application/pdf", data: p.data } }))) }],
    generationConfig: {
      temperature: tarea === "examen" ? 0.1 : 0.4,
      responseMimeType: "application/json",
      maxOutputTokens: 12000
    }
  };

  // Respondemos enseguida con una respuesta en flujo y mandamos un espacio cada pocos segundos mientras la IA
  // trabaja. Así Cloudflare no corta la conexión (error 524) cuando un lote de PDF tarda más de ~100 s.
  // El JSON final llega al terminar; si hay error, viene con "_status".
  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const enc = new TextEncoder();
  const latido = setInterval(() => { w.write(enc.encode(" ")).catch(() => {}); }, 8000);
  const trabajo = (async () => {
    let status = 200, texto;
    try {
      const r = await ejecutar(apiKey, payload, tarea, totalCaracteres, recortado);
      status = r.status;
      texto = await r.text();
    } catch (e) {
      status = 500;
      texto = JSON.stringify({ error: "Error interno: " + (e && e.message ? e.message : e) });
    }
    clearInterval(latido);
    try {
      const obj = JSON.parse(texto);
      if (status !== 200) obj._status = status;
      await w.write(enc.encode(JSON.stringify(obj)));
    } catch {
      await w.write(enc.encode(JSON.stringify({ error: "Respuesta inválida del servidor.", _status: 500 })));
    }
    await w.close();
  })();
  context.waitUntil(trabajo);
  return new Response(readable, {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

// Llama a Gemini (con reintentos) y arma la parte pedida. Devuelve un Response JSON.
async function ejecutar(apiKey, payload, tarea, totalCaracteres, recortado) {
  // Intenta cada modelo en orden; reintenta los errores temporales con espera creciente.
  let geminiResp = null;
  const detalles = [];
  let ultimoEstado = 0;
  const esperas = [];

  outer:
  for (const modelo of MODELOS) {
    const url = "https://generativelanguage.googleapis.com/v1beta/" +
      modelo + ":generateContent?key=" + encodeURIComponent(apiKey);

    for (let intento = 1; intento <= 3; intento++) {
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (r.ok) {
          geminiResp = r;
          break outer;
        }
        const cuerpoError = await r.text();
        ultimoEstado = r.status;
        detalles.push(modelo.replace("models/", "") + " intento " + intento + " → HTTP " + r.status +
          (r.status === 429 ? " " + (cuerpoError.match(/"quotaMetric"\s*:\s*"([^"]+)"/) || ["", ""])[1] +
            " " + (cuerpoError.match(/"quotaId"\s*:\s*"([^"]+)"/) || ["", ""])[1] : ""));
        if (r.status === 429) {
          // Gemini indica cuánto esperar ("retryDelay": "23s"). Si es largo, se lo devolvemos a la app para que espere.
          const m = cuerpoError.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
          const seg = m ? Math.ceil(parseFloat(m[1])) : 20;
          esperas.push(seg);
          if (seg > 10) break; // cada modelo tiene su propia cuota: probamos el siguiente
        }
        if (REINTENTABLES.includes(r.status) && intento < 3) {
          // 429 (límite por minuto) necesita esperar más que un 502.
          const espera = (r.status === 429 ? 5000 : 800) * intento;
          await new Promise(res => setTimeout(res, espera));
          continue;
        }
        break;
      } catch (e) {
        detalles.push(modelo.replace("models/", "") + " intento " + intento + " → " + e.message);
        if (intento < 3) {
          await new Promise(res => setTimeout(res, 800 * intento));
          continue;
        }
      }
    }
  }

  if (!geminiResp) {
    return json({
      error: ultimoEstado === 429
        ? "La IA llegó a su límite por minuto."
        : "La IA está sobrecargada o rechazó la solicitud. Intenta de nuevo en unos segundos.",
      detalle: detalles.join(" || "),
      reintentarEn: esperas.length ? Math.min.apply(null, esperas) : 0
    }, ultimoEstado === 429 ? 429 : 502);
  }

  const data = await geminiResp.json();
  const cand = data && data.candidates && data.candidates[0];
  const textoGenerado = cand && cand.content && cand.content.parts && cand.content.parts[0] && cand.content.parts[0].text;
  const finishReason = cand && cand.finishReason;

  if (!textoGenerado) {
    let motivo = "Gemini no devolvió contenido utilizable.";
    if (finishReason === "SAFETY") motivo += " (bloqueado por filtro de seguridad)";
    else if (finishReason === "MAX_TOKENS") motivo += " (se alcanzó el límite de longitud)";
    else if (finishReason) motivo += " (finishReason: " + finishReason + ")";
    return json({ error: motivo }, 502);
  }

  let resultado;
  try {
    resultado = JSON.parse(textoGenerado);
  } catch {
    const match = textoGenerado.match(/\{[\s\S]*\}/);
    if (match) {
      try { resultado = JSON.parse(match[0]); } catch { /* cae abajo */ }
    }
  }

  if (!resultado) {
    let motivo = "No se pudo interpretar la respuesta de la IA.";
    if (finishReason === "MAX_TOKENS") motivo += " La respuesta se cortó por ser muy larga.";
    return json({ error: motivo }, 502);
  }

  const lista = (x) => (Array.isArray(x) ? x : []);
  const salida = { tarea: tarea };
  if (tarea === "base") {
    salida.resumen = typeof resultado.resumen === "string" ? resultado.resumen : "";
    salida.puntos = lista(resultado.puntos);
    salida.flashcards = lista(resultado.flashcards);
  } else if (tarea === "nuevas") {
    salida.preguntasNuevas = lista(resultado.preguntasNuevas);
  } else if (tarea === "examen") {
    salida.preguntasExamen = lista(resultado.preguntasExamen);
  } else if (tarea === "formulas") {
    salida.formulas = lista(resultado.formulas);
  } else {
    salida.cobertura = lista(resultado.cobertura);
  }
  salida.meta = {
    totalCaracteres: totalCaracteres,
    caracteresProcesados: recortado ? MAX_CHARS : totalCaracteres,
    recortado: recortado
  };
  return json(salida, 200);
}

const REGLA_PREGUNTA =
  '{ "texto": "enunciado", "opciones": ["op A","op B","op C"], "correcta": 0 }';

function construirPrompt(tarea, texto, materia, temario, desde, hasta, cantidad, nombresPdf) {
  const intro = [
    "Eres un profesor experto que ayuda a estudiantes de secundaria de Costa Rica",
    "a estudiar para un examen. La materia es: " + materia + ".",
    "Trabaja SOLO con el material entregado al final, en ESPAÑOL.",
    "Devuelve ÚNICAMENTE un objeto JSON válido (sin texto adicional, sin markdown).",
    "FÓRMULAS: si el material trae fórmulas, ecuaciones, unidades o expresiones matemáticas/científicas,",
    "inclúyelas ESCRITAS EN LaTeX entre signos de dólar, por ejemplo $A = \\pi r^2$ o $v = \\frac{d}{t}$,",
    "tanto en el resumen y los puntos como en las flashcards, preguntas y opciones. Usa $...$ para",
    "las fórmulas en línea y no uses otros delimitadores. No escribas el signo $ para otra cosa."
  ];
  if (nombresPdf && nombresPdf.length) {
    intro.push("Además del texto, se adjuntan " + nombresPdf.length + " PDF (" + nombresPdf.join(", ") +
      ") que forman parte del MATERIAL. Léelos completos como imágenes: incluye lo que aparece en fórmulas," +
      " tablas, gráficos y dibujos con su explicación.");
  }
  let reglas;

  if (tarea === "base") {
    reglas = [
      "Forma exacta del JSON:",
      "{",
      '  "resumen": "string con un resumen extenso y completo, en varios párrafos",',
      '  "puntos": [ { "titulo": "string", "items": ["string", "string"] } ],',
      '  "flashcards": [ { "q": "pregunta corta", "a": "respuesta corta" } ]',
      "}",
      "",
      "- 'resumen': COMPLETO, de principio a fin del material. Si hay unidades o temas, recórrelos TODOS",
      "  en orden, con subtítulos (por ejemplo 'UNIDAD 1: ...') y un párrafo (o varios) por cada uno.",
      "  Para un documento largo (más de 100 páginas) debe tener AL MENOS 8 a 15 párrafos.",
      "- 'puntos': entre 10 y 18 bloques temáticos, cada uno con 3 a 6 items. Cubre TODAS las unidades.",
      "- 'flashcards': entre 15 y 25 tarjetas repartidas por todo el material.",
      "- Si el material trae FÓRMULAS, ecuaciones o definiciones matemáticas/científicas, inclúyelas",
      "  escritas en texto en el resumen y en los puntos (por ejemplo 'Área del círculo = π × r²').",
      "- Cubre también los temas del FINAL del material.",
      "- El material puede incluir VARIOS documentos (marcados con '===== DOCUMENTO: ... =====').",
      "- Lenguaje claro y apropiado para noveno año."
    ];
  } else if (tarea === "nuevas") {
    reglas = [
      "Forma exacta del JSON:",
      '{ "preguntasNuevas": [ ' + REGLA_PREGUNTA + " ] }",
      "",
      "- Crea entre " + cantidad.replace(" a ", " y ") + " preguntas NUEVAS de selección única con exactamente 3 opciones.",
      "- 'correcta' es el índice (0, 1 o 2) de la opción correcta.",
      "- Imita el estilo, formato y dificultad de un examen MEP (enunciado con texto o esquema para",
      "  leer y opciones A/B/C). Si el material incluye un examen de práctica, no repitas sus preguntas.",
      "- Cubre distintos temas de TODO el material."
    ];
  } else if (tarea === "examen") {
    reglas = [
      "Forma exacta del JSON:",
      '{ "preguntasExamen": [ { "numero": 1, "texto": "enunciado", "opciones": ["op A","op B","op C"], "correcta": 0 } ] }',
      "",
      "El material es un EXAMEN o PRÁCTICA con preguntas numeradas.",
      "- Copia las preguntas numeradas de la " + desde + " a la " + hasta + " (inclusive), TODAS, sin omitir ninguna",
      "  y sin resumir. Copia cada una TAL CUAL: mismo enunciado y mismas opciones, en el mismo orden.",
      "- 'numero' es el número de la pregunta en el examen.",
      "- 'correcta' es el índice (0, 1 o 2) de la opción correcta. Si el material trae las respuestas,",
      "  úsalas; si no, determínala con tu conocimiento de la materia.",
      "- Si el examen tiene menos preguntas que " + desde + ", devuelve { \"preguntasExamen\": [] }.",
      "- Si solo existen algunas del rango, copia las que existan."
    ];
  } else if (tarea === "formulas") {
    reglas = [
      "Forma exacta del JSON:",
      '{ "formulas": [ { "tema": "Cinemática", "nombre": "Velocidad media", "formula": "v = \\\\frac{d}{t}", "variables": "v: velocidad; d: distancia; t: tiempo", "uso": "una frase: cuándo se usa" } ] }',
      "",
      "Haz un FORMULARIO: extrae TODAS las fórmulas, ecuaciones, leyes, equivalencias de unidades y constantes",
      "importantes del material (matemáticas, física, química), sin omitir ninguna, agrupadas por 'tema'",
      "en el mismo orden en que aparecen. Si hay varios temas o unidades, recórrelos todos hasta el final.",
      "- 'formula': en LaTeX SIN signos de dólar. Para fórmulas químicas usa \\mathrm{H_2SO_4} y para",
      "  reacciones usa \\rightarrow, por ejemplo \\mathrm{2H_2 + O_2 \\rightarrow 2H_2O}.",
      "- 'variables': qué significa cada símbolo, con sus unidades (texto corto, sin LaTeX complicado).",
      "- 'uso': una sola frase corta.",
      "- No inventes fórmulas que no estén en el material; si el material no trae ninguna, devuelve { \"formulas\": [] }."
    ];
  } else {
    reglas = [
      "Forma exacta del JSON:",
      '{ "cobertura": [ { "tema": "string", "estado": "cubierto|parcial|no", "nota": "breve justificación" } ] }',
      "",
      "Se te entrega una TABLA DE CONTENIDOS (temario) después del material. Extrae sus temas/subtemas y,",
      "para CADA UNO, determina si está presente en el MATERIAL DE ESTUDIO:",
      "  'cubierto': aparece bien desarrollado. 'parcial': solo se menciona. 'no': no aparece.",
      "En 'nota' una justificación de una frase. Incluye TODOS los temas, en su orden y redacción."
    ];
  }

  const partes = intro.concat([""], reglas, ["", "MATERIAL DE ESTUDIO:", '"""', texto || "(el material está en los PDF adjuntos)", '"""']);
  if (tarea === "cobertura") partes.push('\nTABLA DE CONTENIDOS (temario a comparar):\n"""\n' + temario + '\n"""');
  return partes.join("\n");
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}
