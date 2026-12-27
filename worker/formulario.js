// Worker «zybil-formulario»: recibe la solicitud de demo y el resultado del diagnóstico ISO de zybil.mx, y los manda por correo.
// Se publica a mano en Cloudflare (Workers & Pages → zybil-formulario) en la ruta zybil.mx/api/demo.
// Binding de correo: CORREO (Send email), destino verificado en Email Routing.
import { EmailMessage } from 'cloudflare:email';

const ORIGENES = /^https:\/\/(zybil\.mx|www\.zybil\.mx|([a-z0-9-]+\.)?zybil-landing\.pages\.dev)$/;
const DESDE = 'formulario@zybil.mx';
const DESTINO = 'zybil.app@gmail.com';

const cors = origen => ({
  'Access-Control-Allow-Origin': origen,
  'Access-Control-Allow-Methods': 'POST',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Vary': 'Origin',
});
const responde = (estado, origen) => new Response(JSON.stringify({ ok: estado < 300 }), {
  status: estado,
  headers: { 'Content-Type': 'application/json', ...(origen ? cors(origen) : {}) },
});
const linea = v => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
const b64 = t => btoa(String.fromCharCode(...new TextEncoder().encode(t)));
const b64lineas = t => b64(t).replace(/.{76}/g, '$&\r\n');

export default {
  async fetch(req, env) {
    const origen = req.headers.get('Origin') || '';
    if (!ORIGENES.test(origen)) return responde(403);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origen) });
    if (req.method !== 'POST') return responde(405, origen);

    let d;
    try { d = await req.json(); } catch { return responde(400, origen); }
    if (linea(d.web)) return responde(200, origen); // campo trampa: solo lo llenan los robots

    const n = linea(d.n), e = linea(d.e), c = linea(d.c);
    if (!n || !e || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c)) return responde(422, origen);
    const x = String(d.x ?? '').trim().slice(0, 2000);

    const iso = linea(d.o) === 'Diagnóstico ISO';
    const tipo = { 'Piloto': 'Piloto', 'Cotización': 'Cotización' }[linea(d.o)] || 'Demo';
    const cuerpo = iso ? [
      'Alguien pidió el resultado de su diagnóstico ISO 9001 en zybil.mx',
      '',
      `Nombre: ${n}`,
      `Empresa: ${e}`,
      `Correo: ${c}`,
      '',
      'Sus respuestas:',
      x || '—',
      '',
      'Contesta este correo para mandarle su resultado.',
    ].join('\r\n') : [
      `Nueva solicitud desde zybil.mx: ${tipo}`,
      '',
      `Nombre: ${n}`,
      `Empresa: ${e}`,
      `Correo: ${c}`,
      `Teléfono: ${linea(d.t) || '—'}`,
      `Unidades operativas: ${linea(d.m) || '—'}`,
      `Puesto: ${linea(d.p) || '—'}`,
      `Hoy controla la producción con: ${linea(d.h) || '—'}`,
      '',
      'Qué le gustaría resolver primero:',
      x || '—',
      '',
      'Contesta este correo para responderle directo.',
    ].join('\r\n');

    const mensaje = [
      `From: Zybil <${DESDE}>`,
      `To: ${DESTINO}`,
      `Reply-To: ${c}`,
      `Subject: =?UTF-8?B?${b64(`${iso ? 'Diagnóstico ISO' : tipo}: ${e} (${n})`)}?=`,
      `Message-ID: <${crypto.randomUUID()}@zybil.mx>`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64lineas(cuerpo),
    ].join('\r\n');

    try {
      await env.CORREO.send(new EmailMessage(DESDE, DESTINO, mensaje));
    } catch (err) {
      console.error('No se pudo mandar la solicitud', err && err.message);
      return responde(502, origen);
    }
    return responde(200, origen);
  },
};
