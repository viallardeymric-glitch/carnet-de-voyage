// Réservations (ex-« Coffre-fort ») : fiches détaillées des vols, trains et hébergements (lues depuis
// une capture d'écran, un texte collé, ou saisies), ajoutables au planning ; plus les billets, QR codes
// et PDF. Tout est chiffré. Face ID ou code selon le réglage (Toujours / Une fois / Jamais).
// Fichiers chiffrés (AES-256) et stockés uniquement sur ce téléphone, lisibles hors-ligne.
import { html, useEffect, useState } from '../../vendor/preact.js';
import { listDocs, addFile, addBooking, updateBooking, removeDoc, openFile, useSharedVault, onVaultChange } from '../core/vault.js';
import { useApp } from '../core/app.js';
import { ls } from '../core/config.js';
import { pushKey } from '../core/sharedKeys.js';
import { biometricsEnabled, verifyBiometrics, checkPin, pinLength, markSession, vaultOpenWithoutAsking } from '../core/lock.js';
import { KIND_LABELS } from '../lib/bookingParser.js';
import { emptyFiche, readImages, readText, canReadImages, ficheTitle } from '../lib/bookings.js';
import { BookingForm, BookingCard } from '../ui/Booking.js';
import PinPad from '../ui/PinPad.js';
import { openDoc } from '../ui/DocViewer.js';
import { Card, Button, Chip, Icon, Subtitle, SafetyBox, Empty } from '../ui/components.js';
import { confirm, toast } from '../ui/dialogs.js';

const KINDS = ['vol', 'train', 'hebergement', 'activite', 'autre'];
// Fiches dans l'ordre du voyage : date puis heure de départ (ou d'arrivée à l'hôtel).
const sortKey = (d) => `${d.depDate || d.inDate || '9'} ${d.depTime || d.inTime || ''} ${d.kind === 'hebergement' ? 1 : 0}`;

export default function VaultView() {
  const [open, setOpen] = useState(() => vaultOpenWithoutAsking());
  const [pin, setPin] = useState('');
  const [docs, setDocs] = useState([]);
  const [parsing, setParsing] = useState(false);
  const [raw, setRaw] = useState('');
  const [reading, setReading] = useState(false);
  const [drafts, setDrafts] = useState([]); // fiches à relire avant enregistrement
  const [draftTotal, setDraftTotal] = useState(0);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('vol');
  const bio = biometricsEnabled();
  const len = pinLength();

  const { mode, user, tripId, trip } = useApp();
  // Coffre commun : rangé dans un voyage « maison » fixe, pour retrouver passeports et billets partout.
  let home = null;
  if (mode === 'firebase' && user && tripId) {
    home = ls.get('vaultTrip', null);
    if (!home) {
      home = tripId;
      ls.set('vaultTrip', home);
      pushKey('vaultTrip', home);
    }
  }
  const sharedPath = home ? `trips/${home}/meta` : null;
  const refresh = async () => setDocs(await listDocs());
  useEffect(() => {
    if (!open) return undefined;
    const stop = useSharedVault(sharedPath);
    const off = onVaultChange(refresh);
    refresh();
    return () => {
      off();
      stop();
    };
  }, [open, sharedPath]);

  const unlocked = () => (markSession(true), setOpen(true));
  const faceId = async () => (await verifyBiometrics()) && unlocked();
  const onPin = async (v) => {
    setPin(v);
    if (v.length < len) return;
    if (await checkPin(v)) unlocked();
    else toast('Code incorrect');
    setPin('');
  };

  const importFile = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    try {
      for (const f of files) await addFile(f, { title: files.length === 1 && title ? title : f.name.replace(/\.[^.]+$/, ''), kind });
      toast(sharedPath ? `${files.length} document(s) chiffré(s) et partagé(s) avec l'autre téléphone` : `${files.length} document(s) chiffré(s) et rangé(s)`);
    } catch (err) {
      toast(err.message);
    }
    setTitle('');
    refresh();
  };

  const startDrafts = (list) => {
    if (!list.length) return toast('Aucune réservation trouvée : saisissez-la à la main.');
    setDrafts(list);
    setDraftTotal(list.length);
    setParsing(false);
    setRaw('');
  };
  const readCapture = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    setReading(true);
    try {
      startDrafts(await readImages(files, trip));
    } catch (err) {
      toast(err.message);
    }
    setReading(false);
  };
  const readPasted = async () => {
    setReading(true);
    try {
      startDrafts(await readText(raw, trip));
    } catch (err) {
      toast(err.message);
    }
    setReading(false);
  };
  const nextDraft = () => setDrafts((d) => d.slice(1));
  const saveFiche = async (f) => {
    const { id, hasFile, ...meta } = f;
    if (id) await updateBooking(id, { ...meta, addedAt: meta.addedAt || new Date().toISOString() });
    else await addBooking({ ...meta, title: meta.title || '' });
    toast(`${ficheTitle(f)} enregistré`);
    nextDraft();
    refresh();
  };
  const removeFiche = async (d) => {
    if (await confirm('Supprimer cette réservation ?', ficheTitle(d), 'Supprimer')) {
      await removeDoc(d.id);
      refresh();
    }
  };

  // Visionneuse plein écran (croix toujours visible, geste retour du téléphone pris en charge).
  const show = (d) => openDoc({ title: d.title, isPdf: d.isPdf, isImage: d.isImage, load: () => openFile(d.id) });

  if (!open)
    return html`<div class="lock" style="padding-top:30px">
      <div style="font-size:44px;color:var(--cyan)"><${Icon} name="lock" /></div>
      <h2 class="title">Réservations verrouillées</h2>
      ${bio ? html`<${Button} title="Ouvrir avec Face ID" icon="face-smile" onClick=${faceId} style="max-width:320px" />` : null}
      <div class="muted small mt">${bio ? 'ou saisissez votre code' : 'Saisissez votre code'}</div>
      <${PinPad} value=${pin} length=${len} onChange=${onPin} onBiometrics=${bio ? faceId : null} />
    </div>`;

  const fiches = docs.filter((d) => d.fiche).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const files = docs.filter((d) => !d.fiche);
  const groups = [...KINDS, 'reservation'].map((k) => [k, files.filter((d) => (d.kind || 'autre') === k)]).filter(([, l]) => l.length);

  return html`<div class="page">
    <${SafetyBox} title="Sécurité des réservations" icon="shield-halved">
      ${sharedPath
        ? html`<p><b>Réservations communes</b> : ce que l'un ajoute apparaît chez l'autre. Les fichiers sont chiffrés (AES-256) sur le téléphone avant d'être envoyés : seuls vos deux téléphones peuvent les lire, et ils restent disponibles hors-ligne.</p>`
        : html`<p>Vos fichiers sont chiffrés (AES-256) et restent sur ce téléphone. Activez la synchronisation pour partager vos réservations avec l'autre téléphone.</p>`}
    </${SafetyBox}>

    ${drafts.length
      ? html`<${BookingForm} key=${`${draftTotal}-${drafts.length}-${drafts[0].id || ''}`} initial=${drafts[0]} step=${draftTotal > 1 ? `Réservation ${draftTotal - drafts.length + 1} / ${draftTotal} : vérifiez` : drafts[0].id ? null : 'Vérifiez et enregistrez'} onSave=${saveFiche} onCancel=${nextDraft} />`
      : html`<${Card}>
          <div class="bold">Ajouter une réservation</div>
          <div class="muted xs mb">Vol, train ou hôtel : les détails s’affichent ici et s’ajoutent au planning en un geste.</div>
          <div class="row">
            <label class=${`btn sm accent grow ${reading ? 'disabled' : ''}`} style="margin:0">${reading ? html`<span class="spinner" style="width:16px;height:16px;margin:0;border-width:2px"></span>` : html`<${Icon} name="camera" />`}Capture<input type="file" accept="image/*" multiple hidden disabled=${reading} onChange=${readCapture} /></label>
            <button class="btn sm grow" style="margin:0" onClick=${() => setParsing(!parsing)}><${Icon} name="paste" />Coller</button>
            <button class="btn sm grow" style="margin:0" onClick=${() => startDrafts([emptyFiche('vol')])}><${Icon} name="pen" />Saisir</button>
          </div>
          ${!canReadImages() ? html`<div class="muted xs mt">Pour lire les captures, ajoutez une clé Gemini (gratuite) dans Réglages.</div>` : html`<div class="muted xs mt">La capture est lue par l’IA Gemini (Google), puis vous vérifiez avant d’enregistrer.</div>`}
          ${parsing
            ? html`<textarea class="input mt" style="min-height:110px" value=${raw} onInput=${(e) => setRaw(e.target.value)} placeholder="Collez l’email ou le texte de confirmation…"></textarea>
                <${Button} title="Lire le texte" icon="wand-magic-sparkles" small disabled=${!raw} loading=${reading} onClick=${readPasted} />`
            : null}
        </${Card}>`}

    ${fiches.length ? html`<${Subtitle}>Mes réservations</${Subtitle}>` : null}
    ${fiches.map((d) => html`<${BookingCard} f=${d} trip=${trip} tripId=${tripId} onEdit=${() => (setDrafts([d]), setDraftTotal(1), scrollTo(0, 0))} onRemove=${() => removeFiche(d)} />`)}

    <${Subtitle}>Billets et documents</${Subtitle}>
    <${Card}>
      <input class="input" placeholder="Titre (ex. Carte d’embarquement aller)" value=${title} onInput=${(e) => setTitle(e.target.value)} />
      <div class="chips wrap mb">${KINDS.map((k) => html`<${Chip} label=${KIND_LABELS[k].label} icon=${KIND_LABELS[k].icon} active=${kind === k} onClick=${() => setKind(k)} />`)}</div>
      <div class="row">
        <label class="btn sm grow" style="margin:0"><${Icon} name="image" />Photo / QR<input type="file" accept="image/*" multiple hidden onChange=${importFile} /></label>
        <label class="btn sm grow" style="margin:0"><${Icon} name="file-pdf" />PDF<input type="file" accept="application/pdf,image/*" multiple hidden onChange=${importFile} /></label>
      </div>
    </${Card}>

    ${files.length === 0 ? html`<${Empty} icon="folder-open" text="Aucun document pour l'instant." />` : null}
    ${groups.map(
      ([k, list]) => html`<${Subtitle}>${KIND_LABELS[k].label}</${Subtitle}>
        ${list.map(
          (d) => html`<${Card} onClick=${d.hasFile ? () => show(d) : null}>
            <div class="row">
              <${Icon} name=${d.isPdf ? 'file-pdf' : d.isImage ? 'qrcode' : KIND_LABELS[d.kind]?.icon || 'file'} style="color:var(--cyan);font-size:22px;width:26px" />
              <div class="grow">
                <div class="bold">${d.title}</div>
                ${d.reference ? html`<div class="muted small">Réf. ${d.reference}</div>` : null}
                ${d.flights?.length ? html`<div class="muted small">${d.flights.join(' · ')}</div>` : null}
                ${d.dates?.length ? html`<div class="muted small">${d.dates.join(' → ')}${d.times?.length ? ` · ${d.times.join(', ')}` : ''}</div>` : null}
              </div>
              <button
                class="iconbtn"
                onClick=${async (e) => {
                  e.stopPropagation();
                  if (await confirm('Supprimer ce document ?', d.title, 'Supprimer')) {
                    await removeDoc(d.id);
                    refresh();
                  }
                }}
              ><${Icon} name="trash-can" /></button>
            </div>
          </${Card}>`
        )}`
    )}

  </div>`;
}
