import express from "express";
import helmet from "helmet";
import cors from "cors";
import basicAuth from "basic-auth";
import dayjs from "dayjs";
import pkg from "pg";
const { Pool } = pkg;

const app = express();
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: "256kb" }));

// ===== ENV =====
const API_KEY   = process.env.API_KEY   || "cambia-esta-api-key";
const DASH_USER = process.env.DASH_USER || "admin";
const DASH_PASS = process.env.DASH_PASS || "cambia-esta-pass";
const DATABASE_URL = process.env.DATABASE_URL;

// ===== DB =====
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL?.includes("render.com") ? { rejectUnauthorized: false } : undefined
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS readings (
      id          BIGSERIAL PRIMARY KEY,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      payload     JSONB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_readings_created ON readings(created_at DESC);
  `);
}
initDb().catch(console.error);

// ===== Auth lectura (dashboard y /data/*) =====
function requireAuth(req, res, next) {
  const user = basicAuth(req);
  if (!user || user.name !== DASH_USER || user.pass !== DASH_PASS) {
    res.set("WWW-Authenticate", 'Basic realm="meteo-guada"');
    return res.status(401).send("Auth required");
  }
  next();
}

// ===== Recepción de datos del Wemos =====
// Espera exactamente el JSON que hoy devuelve tu /json local (campos: temp_c, hum_pct, press_hpa, alt_m, lux, dew_c, heatindex_c, abs_hum_gm3, trend, forecast, fc_title, fc_detail, slope_hpah, tmin_c, tmin_ts, tmax_c, tmax_ts, rssi_dbm, uptime_s, bme_ok)
app.post("/update", async (req, res) => {
  const key = req.headers["x-api-key"];
  if (key !== API_KEY) return res.status(401).json({ error: "invalid api key" });
  if (!req.body || Object.keys(req.body).length === 0) return res.status(400).json({ error: "empty body" });

  // Guarda tal cual
  await pool.query("INSERT INTO readings(payload) VALUES ($1)", [req.body]);
  return res.json({ ok: true, at: dayjs().toISOString() });
});

// ===== API lectura =====
app.get("/data/latest", requireAuth, async (_req, res) => {
  const { rows } = await pool.query("SELECT payload,created_at FROM readings ORDER BY created_at DESC LIMIT 1");
  res.json(rows[0] || null);
});

app.get("/data/history", requireAuth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || "720", 10), 5000); // p.ej. ~6h si envías cada 30s
  const { rows } = await pool.query("SELECT payload, created_at FROM readings ORDER BY created_at DESC LIMIT $1", [limit]);
  // Devuelve pares (ts, press)
  const out = rows.reverse().map(r => ({
    ts: Math.floor(new Date(r.created_at).getTime()/1000),
    p:  (r.payload?.press_hpa ?? null)
  }));
  res.json(out);
});

// ===== Dashboard: tu HTML 1:1 (solo pequeños ajustes de rutas) =====
const SLP = 1017.0; // para mostrar en la tarjeta Altitud (igual que en tu firmware)
app.get("/", requireAuth, async (_req, res) => {
  // El HTML es el tuyo. Cambiamos fetch('/json') y fetch('/history') por la API del servidor.
  res.send(`<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>
<title>Meteo – Wemos</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial;margin:14px;background:#f6f7fb;color:#0f172a}
.wrap{max-width:980px;margin:auto}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:14px;box-shadow:0 2px 8px rgba(0,0,0,.04)}
.big{font-size:22px;font-weight:700}.unit{color:#64748b;margin-left:4px}.sub{color:#64748b;font-size:12px}
.row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;align-items:center}
a.btn{display:inline-block;padding:8px 12px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#111;text-decoration:none}
.pill{padding:4px 10px;border-radius:999px;font-weight:600;font-size:13px;display:inline-block;border:1px solid #cbd5e1}
.pill.ok{background:#ecfdf5;border-color:#a7f3d0;color:#065f46}.pill.warn{background:#fffbeb;border-color:#fde68a;color:#92400e}
.pill.bad{background:#fef2f2;border-color:#fecaca;color:#7f1d1d}.pill.neutral{background:#eef2ff;border-color:#c7d2fe;color:#3730a3}
canvas{width:100%!important;height:220px!important}.gauges{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px;margin-top:12px;justify-items:center;align-items:center}
.gauge{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:10px;box-shadow:0 2px 8px rgba(0,0,0,.04);text-align:center;width:100%;max-width:220px}
.gauge svg{width:100%;height:auto}.gauge .label{font-size:12px;color:#64748b}</style>
<script src='https://cdn.jsdelivr.net/npm/chart.js@4.4.0'></script></head><body><div class='wrap'>
<div class='card'><div style='display:flex;justify-content:space-between;align-items:center'><b>Estación Meteorológica - Guadarrama</b><span id='conn' class='pill neutral'>Conectando…</span></div>
<div class='sub' id='extrema' style='margin-top:6px'>Mín — · Máx —</div><div class='gauges'>
<div class='gauge'><div>Temperatura</div><svg viewBox='0 0 120 70'><path d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#e5e7eb' stroke-width='10'/>
<path id='g_t_arc' d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#0ea5e9' stroke-width='10' stroke-linecap='round' stroke-dasharray='0 157'/>
<text id='g_t_text' x='60' y='45' text-anchor='middle' font-size='16' font-weight='700'>--</text><text x='60' y='60' text-anchor='middle' font-size='10' fill='#64748b'>°C</text></svg><div class='label'>Rango -10 a 50 °C</div></div>
<div class='gauge'><div>Sensación térmica</div><svg viewBox='0 0 120 70'><path d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#e5e7eb' stroke-width='10'/>
<path id='g_hi_arc' d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#06b6d4' stroke-width='10' stroke-linecap='round' stroke-dasharray='0 157'/>
<text id='g_hi_text' x='60' y='45' text-anchor='middle' font-size='16' font-weight='700'>--</text><text x='60' y='60' text-anchor='middle' font-size='10' fill='#64748b'>°C</text></svg><div class='label'>Rango -10 a 50 °C</div></div>
<div class='gauge'><div>Humedad</div><svg viewBox='0 0 120 70'><path d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#e5e7eb' stroke-width='10'/>
<path id='g_h_arc' d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#22c55e' stroke-width='10' stroke-linecap='round' stroke-dasharray='0 157'/>
<text id='g_h_text' x='60' y='45' text-anchor='middle' font-size='16' font-weight='700'>--</text><text x='60' y='60' text-anchor='middle' font-size='10' fill='#64748b'>%</text></svg><div class='label'>Rango 0 a 100 %</div></div>
<div class='gauge'><div>Presión</div><svg viewBox='0 0 120 70'><path d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#e5e7eb' stroke-width='10'/>
<path id='g_p_arc' d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#a78bfa' stroke-width='10' stroke-linecap='round' stroke-dasharray='0 157'/>
<text id='g_p_text' x='60' y='45' text-anchor='middle' font-size='16' font-weight='700'>--</text><text x='60' y='60' text-anchor='middle' font-size='10' fill='#64748b'>hPa</text></svg><div class='label'>Rango 850 a 1150 hPa</div></div>
<div class='gauge'><div>Luz</div><svg viewBox='0 0 120 70'><path d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#e5e7eb' stroke-width='10'/>
<path id='g_lx_arc' d='M10,60 A50,50 0 0 1 110,60' fill='none' stroke='#f59e0b' stroke-width='10' stroke-linecap='round' stroke-dasharray='0 157'/>
<text id='g_lx_text' x='60' y='45' text-anchor='middle' font-size='16' font-weight='700'>--</text><text x='60' y='60' text-anchor='middle' font-size='10' fill='#64748b'>lux</text></svg><div class='label'>Rango 0 a 20.000 lux</div></div>
</div></div>
<div class='grid'>
<div class='card'><div>Altitud</div><div class='big' id='alt'>--</div><div class='sub'>m (SLP=${SLP.toFixed(1)})</div></div>
<div class='card'><div>Punto de rocío</div><div class='big' id='dew'>--</div><div class='sub'>°C</div></div>
<div class='card'><div>Humedad absoluta</div><div class='big' id='ah'>--</div><div class='sub'>g/m³</div></div>
<div class='card'><div>WiFi</div><div class='big' id='rssi'>--</div><div class='sub'>dBm (<span id='rssiTxt'>--</span>)</div></div>
</div>
<div class='card' style='margin-top:12px'><div style='display:flex;justify-content:space-between;align-items:center'><b>Presión – última hora</b><span class='sub' id='badge'></span></div><canvas id='ch'></canvas></div>
<div class='card'><b>Pronóstico próximo (1–6 h)</b><div class='row'><span id='fcBadge' class='pill neutral'>—</span><span class='sub' id='slopeTxt'>—</span></div><div id='fcDetail' style='margin-top:6px'>—</div></div>
<div class='row'><a class='btn' href='/data/latest'>Ver JSON</a><a class='btn' href='/data/history'>Histórico (JSON)</a></div>
<p class='sub'>meteo-guada (Render)</p></div>
<script>
let ch,cfg={type:'line',data:{labels:[],datasets:[{data:[],borderWidth:2,tension:.25}]},options:{scales:{x:{ticks:{display:false}}},plugins:{legend:{display:false}}}};
function rssiTxt(v){return v>=-50?'Excelente':v>=-60?'Muy buena':v>=-67?'Buena':v>=-70?'Aceptable':v>=-80?'Justa':'Mala'}
function badgeClassFromTitle(t){t=t.toLowerCase(); if(t.includes('mejora'))return'ok'; if(t.includes('estable'))return'neutral'; if(t.includes('variable'))return'warn'; if(t.includes('inestable')||t.includes('empeora'))return'bad'; return'neutral';}
function arrowFromSlope(s){const SLOW=0.4; if(s>SLOW)return'▲'; if(s<-SLOW)return'▼'; return'▬';}
function setConn(ok){const el=document.getElementById('conn'); if(!el)return; if(ok){el.textContent='Actualizado '+new Date().toLocaleTimeString(); el.className='pill ok';} else {el.textContent='Sin conexión'; el.className='pill bad';}}
function gaugeDash(v,min,max){if(isNaN(v))return'0 157'; v=Math.max(min,Math.min(max,v)); const r=(v-min)/(max-min); const L=157; return (L*r).toFixed(1)+' '+L;}
function setGauge(idA,idT,val,min,max,suf){const a=document.getElementById(idA),t=document.getElementById(idT); if(a)a.setAttribute('stroke-dasharray',gaugeDash(val,min,max)); if(t)t.textContent=isNaN(val)?'--':val.toFixed((suf==='%'||suf==='hPa')?0:1);}
function fmtTs(ts){ if(!ts||ts<1000000000) return '—'; const d=new Date(ts*1000); const p=n=>String(n).padStart(2,'0'); return p(d.getDate())+'/'+p(d.getMonth()+1)+' '+p(d.getHours())+':'+p(d.getMinutes()); }
async function load(){
  try{
    const r=await fetch('/data/latest'); const obj=await r.json(); const j=obj?obj.payload:null;
    if(!j){ setConn(false); return; }
    document.getElementById('alt').innerText=(j.alt_m??NaN).toFixed?.(1)??'--';
    document.getElementById('dew').innerText=(j.dew_c??NaN).toFixed?.(2)??'--';
    document.getElementById('ah').innerText=(j.abs_hum_gm3??NaN).toFixed?.(2)??'--';
    document.getElementById('rssi').innerText=j.rssi_dbm??'--'; document.getElementById('rssiTxt').innerText=rssiTxt(j.rssi_dbm??-100);
    const b=document.getElementById('fcBadge'); const title=j.fc_title||j.forecast||'—'; b.textContent=title; b.className='pill '+badgeClassFromTitle(title);
    const s=(j.slope_hpah??0); document.getElementById('slopeTxt').textContent=arrowFromSlope(s)+' '+(s??0).toFixed(2)+' hPa/h · '+(j.trend||'—');
    document.getElementById('fcDetail').textContent=j.fc_detail||'—';
    const ex=document.getElementById('extrema'); if(ex){ const tmin=isNaN(j.tmin_c)?'--':j.tmin_c.toFixed(1); const tmax=isNaN(j.tmax_c)?'--':j.tmax_c.toFixed(1); ex.textContent='Mín '+tmin+' °C ('+fmtTs(j.tmin_ts)+') · Máx '+tmax+' °C ('+fmtTs(j.tmax_ts)+')'; }
    setGauge('g_t_arc','g_t_text',j.temp_c,-10,50,'°C'); setGauge('g_hi_arc','g_hi_text',j.heatindex_c,-10,50,'°C'); setGauge('g_h_arc','g_h_text',j.hum_pct,0,100,'%'); setGauge('g_p_arc','g_p_text',j.press_hpa,850,1150,'hPa'); setGauge('g_lx_arc','g_lx_text',Math.max(0,Math.min(20000,j.lux)),0,20000,'lux');
    setConn(true);
  } catch(e){ setConn(false); }
}
async function loadHist(){
  try{
    const h=await fetch('/data/history').then(r=>r.json());
    const labels=h.map(x=>x.ts); const p=h.map(x=>x.p??null);
    cfg.data.labels=labels; cfg.data.datasets[0].data=p;
    const badge=document.getElementById('badge'); if(p.length>=2){ const delta=(p[p.length-1]-p[0]).toFixed(1); badge.textContent='Δ '+delta+' hPa'; }
    if(!ch){ ch=new Chart(document.getElementById('ch'),cfg);} else ch.update();
    setConn(true);
  } catch(e){ setConn(false); }
}
load(); loadHist(); setInterval(load,5000); setInterval(loadHist,15000);
</script></body></html>`);
});

// Salud
app.get("/healthz", (_req, res) => res.json({ ok: true, at: Date.now() }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`meteo-guada listening on :${PORT}`));
