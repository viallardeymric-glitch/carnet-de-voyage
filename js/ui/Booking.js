// Fiche de réservation : formulaire (saisie ou relecture après lecture automatique) et carte détaillée
// avec le bouton « Ajouter au planning ».
import { html, useState } from '../../vendor/preact.js';
import { Card, Button, Chip, Icon } from './components.js';
import { toast, confirm } from './dialogs.js';
import { FICHE_KINDS, isTransport, ficheTitle, planTarget, addToPlanning, inPlanning } from '../lib/bookings.js';
import { formatDay, parseISO } from '../lib/dates.js';

const Field = ({ label, value, onInput, type = 'text', placeholder, grow = true }) =>
  html`<label class=${`bfield ${grow ? 'grow' : ''}`}><span>${label}</span><input class="input" type=${type} value=${value || ''} placeholder=${placeholder || ''} onInput=${(e) => onInput(e.target.value)} /></label>`;

export function BookingForm({ initial, step, onSave, onCancel }) {
  const [f, setF] = useState(initial);
  const set = (k) => (v) => setF((o) => ({ ...o, [k]: v }));
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await onSave(f);
    } catch (e) {
      toast(e.message);
    }
    setSaving(false);
  };
  return html`<${Card} cls="bform">
    <div class="bold mb">${step || 'Nouvelle réservation'}</div>
    <div class="chips mb">${FICHE_KINDS.map((k) => html`<${Chip} label=${k.label} icon=${k.icon} active=${f.kind === k.id} onClick=${() => set('kind')(k.id)} />`)}</div>
    ${isTransport(f.kind)
      ? html`<div class="chips mb">
            <${Chip} label="Aller" icon="plane-arrival" active=${f.dir !== 'retour'} onClick=${() => set('dir')('aller')} />
            <${Chip} label="Retour" icon="plane-departure" active=${f.dir === 'retour'} onClick=${() => set('dir')('retour')} />
          </div>
          <div class="row"><${Field} label="Compagnie" value=${f.carrier} onInput=${set('carrier')} placeholder="British Airways" /><${Field} label=${f.kind === 'vol' ? 'N° de vol' : 'N° de train'} value=${f.number} onInput=${set('number')} placeholder="BA2581" /></div>
          <div class="bsub"><${Icon} name="circle-dot" /> Départ</div>
          <${Field} label=${f.kind === 'vol' ? 'Aéroport' : 'Gare'} value=${f.depPlace} onInput=${set('depPlace')} placeholder=${f.kind === 'vol' ? 'Lyon (LYS)' : 'Lyon Part-Dieu'} />
          <div class="row"><${Field} label="Date" type="date" value=${f.depDate} onInput=${set('depDate')} /><${Field} label="Heure" type="time" value=${f.depTime} onInput=${set('depTime')} /></div>
          <div class="bsub"><${Icon} name="location-dot" /> Arrivée</div>
          <${Field} label=${f.kind === 'vol' ? 'Aéroport' : 'Gare'} value=${f.arrPlace} onInput=${set('arrPlace')} placeholder=${f.kind === 'vol' ? 'Londres Gatwick (LGW)' : 'London St Pancras'} />
          <div class="row"><${Field} label="Date" type="date" value=${f.arrDate} onInput=${set('arrDate')} /><${Field} label="Heure" type="time" value=${f.arrTime} onInput=${set('arrTime')} /></div>`
      : html`<${Field} label="Nom" value=${f.name} onInput=${set('name')} placeholder="Novotel London Waterloo" />
          <${Field} label="Adresse" value=${f.address} onInput=${set('address')} placeholder="113 Lambeth Road, Londres" />
          <div class="bsub"><${Icon} name="right-to-bracket" /> Arrivée</div>
          <div class="row"><${Field} label="Date" type="date" value=${f.inDate} onInput=${set('inDate')} /><${Field} label="À partir de" type="time" value=${f.inTime} onInput=${set('inTime')} /></div>
          <div class="bsub"><${Icon} name="right-from-bracket" /> Départ</div>
          <div class="row"><${Field} label="Date" type="date" value=${f.outDate} onInput=${set('outDate')} /><${Field} label="Jusqu’à" type="time" value=${f.outTime} onInput=${set('outTime')} /></div>
          <div class="row"><${Field} label="Chambre" value=${f.room} onInput=${set('room')} placeholder="Supérieure" /><${Field} label="Repas" value=${f.board} onInput=${set('board')} placeholder="Petit-déjeuner inclus" /></div>
          <${Field} label="Voyageurs" value=${f.guests} onInput=${set('guests')} placeholder="2 adultes, 1 enfant" />
          <div class="row"><${Field} label="Téléphone" type="tel" value=${f.phone} onInput=${set('phone')} /><${Field} label="E-mail" type="email" value=${f.email} onInput=${set('email')} /></div>`}
    <div class="bsub"><${Icon} name="ticket" /> Réservation</div>
    <div class="row"><${Field} label="Référence" value=${f.reference} onInput=${set('reference')} /><${Field} label="Au nom de" value=${f.holder} onInput=${set('holder')} /></div>
    <${Field} label="Titre (facultatif)" value=${f.title} onInput=${set('title')} placeholder=${ficheTitle({ ...f, title: '' })} />
    <${Field} label="Notes" value=${f.notes} onInput=${set('notes')} placeholder="Bagages, siège, demande spéciale…" />
    <${Button} title="Enregistrer" icon="floppy-disk" variant="accent" loading=${saving} onClick=${save} />
    <${Button} title=${/\d+ \/ \d+/.test(step || '') ? 'Ignorer celle-ci' : 'Annuler'} variant="ghost" small onClick=${onCancel} />
  </${Card}>`;
}

const copy = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copié');
  } catch {
    toast(text);
  }
};

const When = ({ date, time, prefix }) =>
  html`<div class="muted small">${date ? formatDay(date) : ''}</div><div class="btime">${prefix && time ? html`<small>${prefix} </small>` : null}${time || '—'}</div>`;

function nights(a, b) {
  if (!a || !b) return null;
  const n = Math.round((parseISO(b) - parseISO(a)) / 86400000);
  return n > 0 ? n : null;
}

export function BookingCard({ f, trip, tripId, onEdit, onRemove }) {
  const [busy, setBusy] = useState(false);
  const kind = FICHE_KINDS.find((k) => k.id === f.kind) || FICHE_KINDS[0];
  const target = planTarget(f);
  const plan = async () => {
    if (!trip || !tripId) return toast('Ouvrez d’abord un voyage.');
    const cur = trip[target.field];
    if (target.field === 'lodging' && cur?.name && cur.name !== f.name && !(await confirm('Changer d’hébergement ?', `${cur.name} sera remplacé par ${f.name} pour ce voyage.`, 'Remplacer', false))) return;
    setBusy(true);
    try {
      const { message, later } = await addToPlanning(f, trip, tripId);
      toast(message);
      later?.then((m) => m && toast(m));
    } catch (e) {
      toast(e.message || 'Impossible d’ajouter au planning.');
    }
    setBusy(false);
  };
  const n = nights(f.inDate, f.outDate);
  const planned = inPlanning(f, trip);
  return html`<${Card} cls="bcard">
    <div class="row">
      <${Icon} name=${kind.icon} style="color:var(--cyan);font-size:20px;width:24px" />
      <div class="grow bold">${ficheTitle(f)}</div>
      ${isTransport(f.kind) ? html`<span class="bdir">${f.dir === 'retour' ? 'Retour' : 'Aller'}</span>` : null}
    </div>
    ${isTransport(f.kind)
      ? html`<div class="bleg">
            <div><${When} date=${f.depDate} time=${f.depTime} /><div class="small">${f.depPlace || '—'}</div></div>
            <div class="bmid"><${Icon} name=${kind.icon} />${f.number ? html`<small>${f.number}</small>` : null}</div>
            <div class="right"><${When} date=${f.arrDate || f.depDate} time=${f.arrTime} /><div class="small">${f.arrPlace || '—'}</div></div>
          </div>
          ${f.carrier ? html`<div class="muted small">${f.carrier}</div>` : null}`
      : html`${f.address ? html`<a class="small blink" href=${`https://maps.apple.com/?q=${encodeURIComponent([f.name, f.address].filter(Boolean).join(', '))}`} target="_blank" rel="noopener"><${Icon} name="location-dot" /> ${f.address}</a>` : null}
          <div class="bleg">
            <div><div class="bsub" style="margin:0"><${Icon} name="right-to-bracket" /> Arrivée</div><${When} date=${f.inDate} time=${f.inTime} prefix="dès" /></div>
            <div class="right"><div class="bsub" style="margin:0;justify-content:flex-end"><${Icon} name="right-from-bracket" /> Départ</div><${When} date=${f.outDate} time=${f.outTime} prefix="jusqu’à" /></div>
          </div>
          <div class="bfacts small">
            ${n ? html`<span><${Icon} name="moon" /> ${n} nuit${n > 1 ? 's' : ''}</span>` : null}
            ${f.room ? html`<span><${Icon} name="door-open" /> ${f.room}</span>` : null}
            ${f.board ? html`<span><${Icon} name="utensils" /> ${f.board}</span>` : null}
            ${f.guests ? html`<span><${Icon} name="users" /> ${f.guests}</span>` : null}
          </div>
          <div class="bfacts small">
            ${f.phone ? html`<a class="blink" href=${`tel:${f.phone.replace(/\s/g, '')}`}><${Icon} name="phone" /> ${f.phone}</a>` : null}
            ${f.email ? html`<a class="blink" href=${`mailto:${f.email}`}><${Icon} name="at" /> ${f.email}</a>` : null}
          </div>`}
    ${f.reference
      ? html`<button class="bref" onClick=${() => copy(f.reference)}><span class="muted small">Réservation</span><b class="grow">${f.reference}</b><${Icon} name="copy" /></button>`
      : null}
    ${f.holder ? html`<div class="muted xs">Au nom de ${f.holder}</div>` : null}
    ${f.notes ? html`<div class="small mt">${f.notes}</div>` : null}
    ${planned
      ? html`<div class="bplanned"><${Icon} name="circle-check" /> Dans le planning (${target.field === 'lodging' ? 'hébergement' : target.field === 'arrival' ? 'arrivée' : 'départ'})</div>`
      : html`<${Button} title="Ajouter au planning" icon="calendar-plus" variant="accent" small loading=${busy} onClick=${plan} />
          <div class="muted xs">${target.field === 'lodging' ? 'Devient l’hébergement du voyage (carte, trajets, planning).' : target.field === 'arrival' ? 'Remplit l’arrivée du voyage et calcule le trajet jusqu’à l’hôtel.' : 'Remplit le départ du voyage et calcule quand quitter l’hôtel.'}</div>`}
    <div class="bactions">
      <button onClick=${onEdit}><${Icon} name="pen" /> Modifier</button>
      ${planned ? html`<button onClick=${plan} disabled=${busy}><${Icon} name="rotate" cls=${busy ? 'fa-spin' : ''} /> ${busy ? 'Mise à jour…' : 'Mettre à jour le planning'}</button>` : null}
      <button class="danger" onClick=${onRemove}><${Icon} name="trash-can" /> Supprimer</button>
    </div>
  </${Card}>`;
}
