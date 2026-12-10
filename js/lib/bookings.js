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
async function locate(query, trip) {
  const near = trip.lodging?.lat ? trip.lodging : trip.city;
  const list = await searchAddress(query, near).catch(() => []);
  const p = list[0];
  if (!p) return null;
  return { name: p.name, lat: p.lat, lon: p.lon, googleId: p.googleId || null, address: p.address || p.tags?.street || '' };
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
    const p = (await locate(q, trip)) || (f.address ? await locate(f.address, trip) : null);
    if (!p) throw new Error('Adresse introuvable sur la carte : vérifiez-la.');
    const lodging = { ...p, name: f.name || p.name, address: f.address || p.address, verified: true };
    await store.update(path, { lodging });
    // Les trajets déjà calculés partaient de l'ancien hôtel : on les recalcule.
    const next = { ...trip, lodging };
    for (const [field, dir, timeField] of [['arrival', 'arrivee', 'arrivalTime'], ['departure', 'depart', 'departureTime']]) {
      const leg = trip[field];
      if (leg?.place?.lat && leg.time) await compute(path, next, leg, field, dir, timeField).catch(() => null);
    }
    return `${lodging.name} est l’hébergement du voyage : les trajets depuis l’aéroport ou la gare partent maintenant de là.`;
  }
  const kind = FICHE_KINDS.find((k) => k.id === f.kind);
  const retour = f.dir === 'retour';
  const placeName = retour ? f.depPlace : f.arrPlace;
  const time = normTime(retour ? f.depTime : f.arrTime);
  if (!placeName) throw new Error(retour ? 'Indiquez l’aéroport ou la gare de départ.' : 'Indiquez l’aéroport ou la gare d’arrivée.');
  if (!time) throw new Error(retour ? 'Indiquez l’heure de départ.' : 'Indiquez l’heure d’arrivée.');
  const query = f.kind === 'vol' && !/a[ée]roport|airport/i.test(placeName) ? `aéroport ${placeName}` : placeName;
  const place = (await locate(query, trip)) || (await locate(placeName, trip));
  if (!place) throw new Error(`« ${placeName} » introuvable sur la carte.`);
  const field = retour ? 'departure' : 'arrival';
  const timeField = retour ? 'departureTime' : 'arrivalTime';
  const dir = retour ? 'depart' : 'arrivee';
  const leg = { mode: kind.mode, place, time, plan: null, ref: f.reference || null, number: f.number || null };
  await store.update(path, { [field]: leg });
  const date = retour ? f.depDate : f.arrDate || f.depDate;
  const warn = date && trip.startDate && date !== (retour ? trip.endDate : trip.startDate) ? ` Attention : la réservation est le ${date.split('-').reverse().join('/')}, le voyage ${retour ? 'se termine' : 'commence'} le ${(retour ? trip.endDate : trip.startDate).split('-').reverse().join('/')}.` : '';
  if (!trip.lodging?.lat) return `${retour ? 'Départ ajouté' : 'Arrivée ajoutée'} au planning. Ajoutez l’hébergement pour avoir le trajet jusqu’à l’hôtel.${warn}`;
  const t = await compute(path, trip, leg, field, dir, timeField).catch(() => null);
  if (!t) return `${retour ? 'Départ ajouté' : 'Arrivée ajoutée'} au planning. Ouvrez-le dans le planning pour calculer le trajet.${warn}`;
  return `${retour ? 'Départ ajouté' : 'Arrivée ajoutée'} au planning : ${retour ? `quitter l’hôtel vers ${t}` : `arrivée à l’hôtel vers ${t}`}, trajet détaillé dans le planning.${warn}`;
}

async function compute(path, trip, leg, field, dir, timeField) {
  const plan = await transferPlan(trip, leg, dir);
  const t = keyTime(leg, dir, plan.routes, plan.ai);
  await store.update(path, { [field]: { ...leg, plan }, ...(t ? { [timeField]: t } : {}) });
  return t;
}
