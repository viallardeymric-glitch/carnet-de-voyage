// Fiches de réservation (vol, train, hébergement) rangées dans l'onglet Réservations :
// lues depuis une capture d'écran ou un texte collé, puis ajoutées au planning du voyage
// (arrivée / départ / hébergement), ce qui calcule le trajet jusqu'à l'hôtel.
import { store } from '../core/store.js';
import { askAI, askVision, hasAI, hasVision, parseLooseJSON } from './assistant.js';
import { parseBooking } from './bookingParser.js';
import { searchAddress } from './places.js';
import { transferPlan, keyTime } from './arrival.js';
import { normTime, frToISO } from './dates.js';

export const FICHE_KINDS = [
  { id: 'vol', label: 'Vol', icon: 'plane', mode: 'avion' },
  { id: 'train', label: 'Train', icon: 'train', mode: 'train' },
  { id: 'hebergement', label: 'Hébergement', icon: 'bed' },
];
export const isTransport = (k) => k === 'vol' || k === 'train';

export const emptyFiche = (kind = 'vol') => ({
  fiche: 1,
  kind,
  title: '',
  reference: '',
  holder: '',
  dir: 'aller',
  carrier: '',
  number: '',
  depPlace: '',
  depDate: '',
  depTime: '',
  arrPlace: '',
  arrDate: '',
  arrTime: '',
  name: '',
  address: '',
  phone: '',
  email: '',
  room: '',
  board: '',
  guests: '',
  inDate: '',
  inTime: '',
  outDate: '',
  outTime: '',
  notes: '',
});

// Titre affiché quand l'utilisateur n'en a pas donné.
export function ficheTitle(f) {
  if (f.title) return f.title;
  if (f.kind === 'hebergement') return f.name || 'Hébergement';
  const dir = f.dir === 'retour' ? 'Retour' : 'Aller';
  const route = f.depPlace && f.arrPlace ? ` ${short(f.depPlace)} → ${short(f.arrPlace)}` : '';
  return `${f.kind === 'train' ? 'Train' : 'Vol'} ${dir.toLowerCase()}${route}`;
}
const short = (s) => (s.match(/\(([A-Z]{3})\)/)?.[1] || s.split(/[,(]/)[0]).trim();

// ------------------------------------------------------------------ lecture automatique
const PROMPT = (tripHint) => `Extrais TOUTES les réservations visibles (vols, trains, hébergements).
Un aller-retour = DEUX réservations (aller et retour). ${tripHint}
Dates au format AAAA-MM-JJ, heures HH:MM (heure locale indiquée). Lieux : nom de la ville + aéroport/gare avec son code s'il existe, ex. « Londres Gatwick (LGW) ».
Ne devine rien : laisse "" ce qui n'est pas écrit SUR CETTE IMAGE. N'extrais un vol ou un train que si ses horaires sont visibles ; ne mets jamais le code de réservation d'un hôtel sur un vol (ni l'inverse). Réponds UNIQUEMENT en JSON strict :
{"reservations":[{"kind":"vol|train|hebergement","dir":"aller|retour","reference":"","holder":"","carrier":"","number":"","depPlace":"","depDate":"","depTime":"","arrPlace":"","arrDate":"","arrTime":"","name":"","address":"","phone":"","email":"","room":"","board":"","guests":"","inDate":"","inTime":"","outDate":"","outTime":"","notes":""}]}`;
const SYSTEM = 'Tu lis des confirmations de réservation de voyage (captures d’application, emails) et tu en extrais les informations exactes, sans rien inventer.';

const hint = (trip) => (trip?.startDate ? `Le voyage va du ${trip.startDate} au ${trip.endDate}${trip.city?.name ? ` à ${trip.city.name}` : ''} : une date sans année est dans cette période.` : '');

function clean(list) {
  return (list || [])
    .filter((r) => r && FICHE_KINDS.some((k) => k.id === r.kind))
    .map((r) => {
      const f = { ...emptyFiche(r.kind) };
      for (const k of Object.keys(f)) if (k !== 'fiche' && r[k] != null && r[k] !== '') f[k] = String(r[k]).trim();
      for (const k of ['depTime', 'arrTime', 'inTime', 'outTime']) f[k] = normTime(f[k]) || '';
      for (const k of ['depDate', 'arrDate', 'inDate', 'outDate']) f[k] = /^\d{4}-\d{2}-\d{2}$/.test(f[k]) ? f[k] : frToISO(f[k] || '') || '';
      if (isTransport(f.kind) && f.dir !== 'retour') f.dir = 'aller';
      return f;
    })
    .filter((f) => (isTransport(f.kind) ? f.depTime || f.arrTime : f.name || f.address));
}

// Captures d'écran : réduites puis lues par Gemini (les images partent chez Google pour la lecture).
// Une requête par capture, en parallèle : plus rapide et plus fiable qu'un seul gros envoi.
export async function readImages(files, trip) {
  const runs = await Promise.allSettled(
    files.map(async (file) => {
      const image = await toJpeg(file);
      const text = await askVision({ question: PROMPT(hint(trip)), images: [image], system: SYSTEM, json: true, max: 2000 });
      return clean(parseLooseJSON(text).reservations);
    })
  );
  const ok = runs.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value);
  if (!ok.length && runs.some((r) => r.status === 'rejected')) throw runs.find((r) => r.status === 'rejected').reason;
  // Plusieurs captures d'une même réservation : on garde une seule fiche (la plus complète).
  // On part de la lecture la plus précise (lieux et heures), complétée champ par champ par les autres.
  const core = (x) => ['depPlace', 'arrPlace', 'depTime', 'arrTime', 'name', 'address', 'inDate'].filter((k) => x[k]).length;
  const groups = new Map();
  for (const f of ok) {
    const id = f.kind === 'hebergement' ? `h|${(f.name || f.address).toLowerCase().slice(0, 12)}` : `t|${f.dir}|${f.depTime || f.arrTime}`;
    groups.set(id, [...(groups.get(id) || []), f]);
  }
  return [...groups.values()].map((list) => {
    const [best, ...rest] = list.sort((a, b) => core(b) - core(a));
    const out = { ...best };
    for (const o of rest) for (const k of Object.keys(out)) if (!out[k] && o[k] && k !== 'reference') out[k] = o[k];
    if (!out.reference) out.reference = rest.find((o) => o.reference && core(o) >= 2)?.reference || '';
    return out;
  });
}

// Texte collé : IA si une clé existe, sinon simple repérage local (référence, dates, heures).
export async function readText(raw, trip) {
  if (hasAI()) {
    try {
      const text = await askAI({ question: `${PROMPT(hint(trip))}\n\nTexte :\n${raw.slice(0, 12000)}`, system: SYSTEM, json: true, max: 2500 });
      const list = clean(parseLooseJSON(text).reservations);
      if (list.length) return list;
    } catch {
      // repli local ci-dessous
    }
  }
  const p = parseBooking(raw);
  const kind = FICHE_KINDS.some((k) => k.id === p.kind) ? p.kind : 'vol';
  const iso = p.dates.map((d) => frToISO(d)).filter(Boolean);
  const f = { ...emptyFiche(kind), reference: p.reference, number: p.flights[0] || '' };
  if (kind === 'hebergement') Object.assign(f, { inDate: iso[0] || '', outDate: iso[1] || '' });
  else Object.assign(f, { depDate: iso[0] || '', arrDate: iso[0] || '', depTime: normTime(p.times[0]) || '', arrTime: normTime(p.times[1]) || '' });
  return [f];
}

export const canReadImages = hasVision;

async function toJpeg(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', 0.8);
  return { mime: 'image/jpeg', data: url.split(',')[1] };
}

// ------------------------------------------------------------------ ajout au planning
// Aéroports courants : coordonnées connues, pas besoin de recherche (qui échoue souvent avec « (LGW) »).
const AIRPORTS = {
  LGW: ['Aéroport de Londres-Gatwick', 51.1537, -0.1821], LHR: ['Aéroport de Londres-Heathrow', 51.47, -0.4543],
  STN: ['Aéroport de Londres-Stansted', 51.886, 0.2389], LTN: ['Aéroport de Londres-Luton', 51.8747, -0.3683],
  LCY: ['London City Airport', 51.5048, 0.0495], SEN: ['Aéroport de Londres-Southend', 51.5714, 0.6956],
  LYS: ['Aéroport Lyon-Saint-Exupéry', 45.7256, 5.0811], CDG: ['Aéroport Paris-Charles-de-Gaulle', 49.0097, 2.5479],
  ORY: ['Aéroport Paris-Orly', 48.7262, 2.3652], BVA: ['Aéroport de Beauvais', 49.4544, 2.1128],
  NCE: ['Aéroport Nice-Côte d’Azur', 43.6584, 7.2159], MRS: ['Aéroport Marseille-Provence', 43.4393, 5.2214],
  GVA: ['Aéroport de Genève', 46.2381, 6.109], BSL: ['EuroAirport Bâle-Mulhouse', 47.59, 7.5291],
  BCN: ['Aéroport de Barcelone', 41.2974, 2.0833], MAD: ['Aéroport de Madrid-Barajas', 40.4983, -3.5676],
  PMI: ['Aéroport de Palma', 39.5517, 2.7388], LIS: ['Aéroport de Lisbonne', 38.7742, -9.1342],
  OPO: ['Aéroport de Porto', 41.2481, -8.6814], FCO: ['Aéroport de Rome-Fiumicino', 41.8003, 12.2389],
  CIA: ['Aéroport de Rome-Ciampino', 41.7994, 12.5949], MXP: ['Aéroport de Milan-Malpensa', 45.63, 8.7231],
  VCE: ['Aéroport de Venise', 45.5053, 12.3519], NAP: ['Aéroport de Naples', 40.886, 14.2908],
  AMS: ['Aéroport d’Amsterdam-Schiphol', 52.3105, 4.7683], BRU: ['Aéroport de Bruxelles', 50.901, 4.4844],
  DUB: ['Aéroport de Dublin', 53.4264, -6.2499], EDI: ['Aéroport d’Édimbourg', 55.95, -3.3725],
  BER: ['Aéroport de Berlin-Brandebourg', 52.3667, 13.5033], MUC: ['Aéroport de Munich', 48.3538, 11.7861],
  VIE: ['Aéroport de Vienne', 48.1103, 16.5697], PRG: ['Aéroport de Prague', 50.1008, 14.26],
  ATH: ['Aéroport d’Athènes', 37.9364, 23.9445], CPH: ['Aéroport de Copenhague', 55.618, 12.656],
};

async function search(q, near) {
  try {
    return (await searchAddress(q, near))[0] || null;
  } catch {
    return null;
  }
}
async function locate(query, trip, { airport = false } = {}) {
  const code = airport ? query.match(/\(([A-Z]{3})\)|\b([A-Z]{3})\b/) : null;
  const known = code && AIRPORTS[code[1] || code[2]];
  if (known) return { name: known[0], lat: known[1], lon: known[2], googleId: null, address: '' };
  const near = trip.lodging?.lat ? trip.lodging : trip.city;
  const clean = query.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  const tries = airport ? [`aéroport ${clean}`, `${clean} airport`, clean] : [query, clean];
  for (const q of [...new Set(tries)]) {
    const p = await search(q, near);
    if (p) return { name: p.name, lat: p.lat, lon: p.lon, googleId: p.googleId || null, address: p.address || p.tags?.street || '' };
  }
  return null;
}

// Ce que la fiche va changer dans le voyage (pour le texte du bouton et la confirmation).
export function planTarget(f) {
  if (f.kind === 'hebergement') return { field: 'lodging', label: 'Hébergement du voyage' };
  return f.dir === 'retour' ? { field: 'departure', label: 'Départ du voyage' } : { field: 'arrival', label: 'Arrivée du voyage' };
}

// La fiche est-elle déjà dans le planning du voyage ?
export function inPlanning(f, trip) {
  if (!trip) return false;
  if (f.kind === 'hebergement') return !!trip.lodging?.name && !!f.name && trip.lodging.name.toLowerCase() === f.name.toLowerCase();
  const leg = f.dir === 'retour' ? trip.departure : trip.arrival;
  const time = normTime(f.dir === 'retour' ? f.depTime : f.arrTime);
  return !!leg?.time && leg.time === time;
}

// Remplit l'arrivée, le départ ou l'hébergement du voyage, puis calcule le trajet vers / depuis l'hôtel.
// Renvoie un message pour l'utilisateur.
export async function addToPlanning(f, trip, tripId) {
  const path = `trips/${tripId}`;
  if (f.kind === 'hebergement') {
    const q = [f.name, f.address].filter(Boolean).join(', ');
    if (!q) throw new Error('Indiquez le nom ou l’adresse de l’hébergement.');
    const p = (await locate(q, trip)) || (f.address ? await locate(f.address, trip) : null) || (f.name ? await locate(f.name, trip) : null);
    if (!p) throw new Error('Adresse introuvable sur la carte : vérifiez-la.');
    const lodging = { ...p, name: f.name || p.name, address: f.address || p.address, verified: true };
    await store.update(path, { lodging });
    // Les trajets déjà calculés partaient de l'ancien hôtel : on les recalcule.
    const next = { ...trip, lodging };
    const later = (async () => {
      let tried = 0;
      let ok = 0;
      for (const [field, dir, timeField] of [['arrival', 'arrivee', 'arrivalTime'], ['departure', 'depart', 'departureTime']]) {
        const leg = trip[field];
        if (!leg?.place?.lat || !leg.time) continue;
        tried++;
        if (await compute(path, next, leg, field, dir, timeField).catch(() => null)) ok++;
      }
      if (!tried) return null;
      return ok ? 'Trajets aéroport ↔ hôtel recalculés dans le planning.' : 'Trajets non recalculés : ouvrez le planning et touchez « Comment aller… ».';
    })();
    return { later, message: `${lodging.name} est l’hébergement du voyage : les trajets depuis l’aéroport ou la gare partent maintenant de là.` };
  }
  const kind = FICHE_KINDS.find((k) => k.id === f.kind);
  const retour = f.dir === 'retour';
  const placeName = retour ? f.depPlace : f.arrPlace;
  const time = normTime(retour ? f.depTime : f.arrTime);
  if (!placeName) throw new Error(retour ? 'Indiquez l’aéroport ou la gare de départ.' : 'Indiquez l’aéroport ou la gare d’arrivée.');
  if (!time) throw new Error(retour ? 'Indiquez l’heure de départ.' : 'Indiquez l’heure d’arrivée.');
  const place = await locate(placeName, trip, { airport: f.kind === 'vol' });
  if (!place) throw new Error(`« ${placeName} » introuvable sur la carte.`);
  const field = retour ? 'departure' : 'arrival';
  const timeField = retour ? 'departureTime' : 'arrivalTime';
  const dir = retour ? 'depart' : 'arrivee';
  const leg = { mode: kind.mode, place, time, plan: null, ref: f.reference || null, number: f.number || null };
  await store.update(path, { [field]: leg });
  const date = retour ? f.depDate : f.arrDate || f.depDate;
  const warn = date && trip.startDate && date !== (retour ? trip.endDate : trip.startDate) ? ` Attention : la réservation est le ${date.split('-').reverse().join('/')}, le voyage ${retour ? 'se termine' : 'commence'} le ${(retour ? trip.endDate : trip.startDate).split('-').reverse().join('/')}.` : '';
  const what = retour ? 'Départ ajouté' : 'Arrivée ajoutée';
  if (!trip.lodging?.lat) return { message: `${what} au planning (${place.name}, ${time}). Ajoutez l’hébergement pour avoir le trajet jusqu’à l’hôtel.${warn}` };
  // Le calcul du trajet (Google + IA) peut prendre un moment : il continue en arrière-plan.
  const later = compute(path, trip, leg, field, dir, timeField)
    .then((t) => (t ? `Trajet calculé : ${retour ? `quitter l’hôtel vers ${t}` : `arrivée à l’hôtel vers ${t}`}. Détails dans le planning.` : null))
    .catch(() => 'Trajet non calculé : ouvrez le planning et touchez « Comment aller… ».');
  return { later, message: `${what} au planning (${place.name}, ${time}). Calcul du trajet avec l’hôtel…${warn}` };
}

async function compute(path, trip, leg, field, dir, timeField) {
  const plan = await transferPlan(trip, leg, dir);
  const t = keyTime(leg, dir, plan.routes, plan.ai);
  await store.update(path, { [field]: { ...leg, plan }, ...(t ? { [timeField]: t } : {}) });
  return t;
}
