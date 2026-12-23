'use strict';
{
// Quelle page afficher ? Lu avant l'affichage pour éviter un clignotement.
const page = { '/compte': 'compte', '/resilier': 'resilier', '/mentions': 'mentions', '/gestion': 'gestion' }[location.pathname.replace(/\/$/, '')];
if (page) document.documentElement.dataset.page = page;

const $ = (i) => document.getElementById(i);
const el = (t, p = {}, ...k) => { const e = Object.assign(document.createElement(t), p); e.append(...k.filter((x) => x != null)); return e; };
async function api(r, donnees, methode) {
  let rep;
  try {
    rep = await fetch('/api?r=' + r, donnees === undefined ? { cache: 'no-store' }
      : { method: methode || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(donnees) });
  } catch { throw new Error('Connexion impossible, réessayez.'); }
  const d = await rep.json().catch(() => ({}));
  if (!rep.ok) throw Object.assign(new Error(d.erreur || 'Un souci est survenu, réessayez.'), { statut: rep.status });
  return d;
}
const champs = (f) => Object.fromEntries(new FormData(f));
const jour = (d, o = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', o);
const photo = (cle, v) => `/api?r=photo&cle=${cle}&v=${encodeURIComponent(v)}`;
function formulaire(f, m, action) {
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = e.submitter || f.querySelector('button');
    if (b.disabled) return;
    b.disabled = true; m.className = 'msg'; m.textContent = 'Un instant…';
    try { m.textContent = (await action(champs(f))) || ''; } catch (x) { m.className = 'msg err'; m.textContent = x.message; }
    b.disabled = false;
  });
}

const PAGES = {

/* ======== accueil ======== */
accueil: async () => {

const choisir = () => {
  const f = document.querySelector('[name=formule]:checked').value;
  $('choix').textContent = f;
  for (const e of document.querySelectorAll('[data-mot]')) e.hidden = e.dataset.mot !== f;
};
for (const e of document.querySelectorAll('[name=formule]')) e.onchange = choisir;
choisir();
$('ouvrir').onclick = () => setTimeout(() => $('f-demande').elements.nom.focus({ preventScroll: true }), 50);
formulaire($('f-demande'), $('m-demande'), async (d) => {
  const r = await api('demande', d);
  $('merci-texte').textContent = `${r.numero ? `Votre référence : ${r.numero}. ` : ''}Laurianne vous répond par e-mail avec son RIB.`;
  $('ouvrir').hidden = true; $('f-demande').hidden = true; $('merci').hidden = false; $('merci').focus();
  $('f-demande').reset(); choisir();
});

try {
  const { contenu, photos, insta } = await api('site');
  for (const e of document.querySelectorAll('[data-t]')) if (contenu[e.dataset.t]) e.textContent = contenu[e.dataset.t];
  if (photos.logo) for (const e of document.querySelectorAll('.logo')) e.style.backgroundImage = `url("${photo('logo', photos.logo)}")`;
  if (photos.atelier) { $('atelier').hidden = false; $('atelier').replaceChildren(el('img', { src: photo('atelier', photos.atelier), alt: "Laurianne à l'atelier" })); }

  const n = new Date(), auj = [n.getFullYear(), n.getMonth() + 1, n.getDate()].map((x) => String(x).padStart(2, '0')).join('-');
  const m = (contenu.marches || []).filter((x) => !x.date || x.date >= auj).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  $('l-marches').replaceChildren(...m.map((x) => el('li', {}, el('b', { textContent: x.lieu }), [x.date && jour(x.date, { weekday: 'long', day: 'numeric', month: 'long' }), x.horaires].filter(Boolean).join(', '))));
  $('l-marches').hidden = !m.length; $('sans-marche').hidden = !!m.length;

  const cartes = insta.length
    ? insta.map((p) => el('a', { href: p.lien, target: '_blank', rel: 'noopener' }, el('img', { src: p.image, alt: '', loading: 'lazy' }), p.texte))
    : [1, 2, 3, 4, 5].filter((i) => photos['photo' + i]).map((i) => el('div', {}, el('img', { src: photo('photo' + i, photos['photo' + i]), alt: "Bouquet de l'Atelier Pampa", loading: 'lazy' })));
  $('posts').replaceChildren(...cartes); $('sans-post').hidden = !!cartes.length;
} catch { /* la page garde ses textes d'origine */ }
},

/* ======== compte ======== */
compte: async () => {

const champ = (lib, name, value, p = {}) => el('label', {}, lib, el('input', { name, value, required: true, ...p }));
const options = (v) => el('select', { name: 'formule' }, ...['3 mois', '6 mois', '12 mois'].map((f) => el('option', { textContent: f, selected: f === v })));

function carte(a) {
  const bloc = el('section', { style: 'display:grid;gap:24px' });
  const infos = {
    demande: ['Votre demande est arrivée', 'Laurianne vous envoie son RIB par e-mail.'],
    actif: [a.prochain ? 'Prochain bouquet ' + jour(a.prochain) : 'Prochain bouquet : date à venir', `Livré au ${a.adresse}, ${a.cp} ${a.ville}`],
    resilie: ['Abonnement résilié', a.fin ? 'Terminé le ' + jour(a.fin) : ''],
  }[a.statut];
  bloc.append(el('div', { style: `padding:30px;background:${a.statut === 'resilie' ? 'var(--corailp)' : 'var(--vert)'};color:${a.statut === 'resilie' ? 'var(--vert)' : '#fff'}` },
    el('h2', { textContent: infos[0], style: 'font-size:clamp(30px,4.4vw,42px);margin-bottom:8px' }), el('p', { textContent: infos[1] }),
    el('p', { style: 'margin-top:12px', textContent: `Bouquet ${a.formule}, référence ${a.numero}` + (a.virement_le ? `, dernier virement reçu le ${jour(a.virement_le)}` : '') })));
  if (a.statut === 'resilie') { bloc.append(el('p', {}, el('a', { className: 'btn', href: '/#abonnements', textContent: 'Reprendre un abonnement' }))); return bloc; }

  const m = el('p', { className: 'msg' }); m.setAttribute('role', 'status');
  const f = el('form', { className: 'boite', style: 'display:grid;gap:16px' }, el('h3', { textContent: 'Formule et livraison' }),
    el('div', { className: 'g' }, el('label', {}, 'Formule', options(a.formule)), champ('Adresse', 'adresse', a.adresse, { autocomplete: 'street-address' }),
      champ('Code postal', 'cp', a.cp, { inputMode: 'numeric', pattern: '[0-9]{5}' }), champ('Ville', 'ville', a.ville), champ('Consigne pour Laurianne', 'consigne', a.consigne, { required: false, maxLength: 300 })),
    el('p', { textContent: "Le changement s'applique au bouquet suivant." }), el('button', { className: 'btn', textContent: 'Enregistrer', style: 'justify-self:start' }), m);
  formulaire(f, m, async (d) => { await api('moi', { ...d, id: a.id }, 'PATCH'); return 'Enregistré. Laurianne est prévenue.'; });

  const zone = el('div', { className: 'act', style: 'margin-top:14px' }), e = el('p', { className: 'msg err', style: 'margin-top:10px' });
  const debut = () => zone.replaceChildren(el('button', { className: 'btn c', textContent: 'Résilier mon contrat', onclick: () => {
    const oui = el('button', { className: 'btn r', textContent: 'Oui, résilier' });
    oui.onclick = async () => { oui.disabled = true; try { bloc.replaceWith(carte(await api('moi/resilier', { id: a.id }))); } catch (x) { e.textContent = x.message; oui.disabled = false; } };
    zone.replaceChildren(oui, el('button', { className: 'btn c', textContent: 'Garder mon abonnement', onclick: debut }));
  } }));
  debut();
  bloc.append(f, el('div', {}, el('h3', { textContent: 'Résilier' }), el('p', { textContent: 'Sans engagement et sans frais. Vous recevez la confirmation par e-mail.' }), zone, e));
  return bloc;
}
const connexion = (v) => { $('f-lien').hidden = !v; };
async function charger() {
  try {
    const d = await api('moi');
    connexion(false); $('sortir').hidden = false; $('m-lien').textContent = '';
    $('abos').replaceChildren(...d.abonnements.map(carte));
    if (!d.abonnements.length) $('abos').append(el('p', { className: 'lead', textContent: "Aucun abonnement pour l'instant." }));
  } catch (x) { connexion(true); if (x.statut !== 401) { $('m-lien').className = 'msg err'; $('m-lien').textContent = x.message; } }
  $('attente').hidden = true;
}
formulaire($('f-lien'), $('m-lien'), async (d) => { await api('connexion', d); return 'Si un abonnement existe à cette adresse, le lien vient de partir. Regardez aussi dans les indésirables.'; });
$('sortir').onclick = async () => { await api('deconnexion', {}); location.reload(); };

const jeton = location.hash.slice(1);
if (/^[\w-]{40,}$/.test(jeton)) {
  history.replaceState(null, '', '/compte');
  try { await api('session', { jeton }); } catch (x) { $('m-lien').className = 'msg err'; $('m-lien').textContent = x.message; }
}
await charger();
},

/* ======== resilier ======== */
resilier: async () => {
let d;
const etape = (n) => { $('f1').hidden = n !== 1; $('f1').style.display = n === 1 ? 'grid' : 'none'; $('recap').hidden = n !== 2; };
$('f1').onsubmit = (e) => { e.preventDefault(); d = champs($('f1')); $('recap-texte').textContent = `${d.nom}\n${d.email}\nAbonnement ${d.numero}`; $('m-resil').textContent = ''; etape(2); };
$('modifier').onclick = () => etape(1);
$('notifier').onclick = async () => {
  $('notifier').disabled = true; $('m-resil').className = 'msg lead'; $('m-resil').textContent = 'Un instant…';
  try { await api('resiliation', d); etape(3); $('m-resil').textContent = 'Votre résiliation est bien enregistrée. La confirmation arrive par e-mail.'; }
  catch (x) { $('m-resil').className = 'msg lead err'; $('m-resil').textContent = x.message; }
  $('notifier').disabled = false;
};
},

/* ======== mentions ======== */
mentions: async () => {
try {
  const { contenu } = await api('site');
  for (const e of document.querySelectorAll('[data-t]')) if (contenu[e.dataset.t]) e.textContent = contenu[e.dataset.t];
} catch { /* textes d'origine */ }
},

/* ======== gestion ======== */
gestion: async () => {

let D, S, D0 = {};
const TEXTES = [['accroche', "Phrase d'accueil"], ['moi_titre', 'Titre de présentation'], ['moi', 'Présentation', 1], ['abo_titre', 'Titre du bouquet'], ['abo', 'Description du bouquet', 1],
  ['prix', 'Prix du bouquet'], ['livr_zone', 'Livraison : zone'], ['livr_prix', 'Livraison : frais'], ['livr_date', 'Livraison : date', 1], ['livr_absent', 'Livraison : en cas d\'absence', 1], ['f1', 'Petit mot pour 3 mois'], ['f2', 'Petit mot pour 6 mois'], ['f3', 'Petit mot pour 12 mois'],
  ['legal', 'Mentions : statut, SIRET, TVA', 1], ['directrice', 'Mentions : directrice de la publication'], ['hebergeur', 'Mentions : hébergeur', 1], ['mediateur', 'Mentions : médiateur', 1], ['donnees', 'Mentions : données personnelles', 1], ['conditions', 'Mentions : conditions des abonnements', 1]];
const PHOTOS = [['logo', 'Remplacer le logo'], ['atelier', "Laurianne à l'atelier"], ...[1, 2, 3, 4, 5].map((i) => ['photo' + i, 'Photo ' + i])];
const court = { day: 'numeric', month: 'short', year: 'numeric' };
const STATUT = { demande: 'À valider', actif: 'Actif', resilie: 'Résilié' };

function perdu(x, m) { if (x.statut === 401) location.reload(); else { m.className = 'msg err'; m.textContent = x.message; } }

function livraisons() {
  const parJour = Object.groupBy ? Object.groupBy(D.abonnements.filter((a) => a.statut === 'actif' && a.prochain), (a) => a.prochain)
    : D.abonnements.filter((a) => a.statut === 'actif' && a.prochain).reduce((o, a) => ((o[a.prochain] ??= []).push(a), o), {});
  const js = Object.keys(parJour).sort();
  $('jours').replaceChildren(...js.map((d, i) => el('div', { className: 'jour' + (i ? '' : ' a') },
    el('h3', { textContent: `${jour(d).replace(/^./, (c) => c.toUpperCase())}, ${parJour[d].length} bouquet${parJour[d].length > 1 ? 's' : ''}${d < D.aujourdhui ? ' (en retard)' : ''}` }),
    ...parJour[d].map((a) => {
      const b = el('button', { className: 'btn p', textContent: 'Livré' });
      b.onclick = async () => { b.disabled = true; $('m-liv').textContent = ''; try { await api('gestion/livre', { id: a.id, prochain: a.prochain }); await rafraichir(); } catch (x) { perdu(x, $('m-liv')); b.disabled = false; } };
      return el('div', { className: 'liv' }, el('div', {}, el('strong', { textContent: a.nom }), el('br'), `${a.adresse}, ${a.cp} ${a.ville}`, ...(a.tel ? [el('br'), a.tel] : []), ...(a.consigne ? [el('br'), el('em', { textContent: a.consigne })] : []), ...(a.virement_le ? [] : [el('br'), el('strong', { className: 'err', textContent: 'Virement non reçu' })])), b);
    }))));
  if (!js.length) $('jours').append(el('p', { textContent: 'Aucune livraison prévue. Donnez une date de prochain envoi à un client pour la voir ici.' }));
}

const champ = (lib, name, value, p = {}) => el('label', {}, lib, el('input', { name, value: value ?? '', ...p }));
const choix = (lib, name, v, o) => el('label', {}, lib, el('select', { name }, ...Object.entries(o).map(([k, t]) => el('option', { value: k, textContent: t, selected: k === String(v) }))));
function fiche(a) {
  const m = el('p', { className: 'msg' }); m.setAttribute('role', 'status');
  const act = el('div', { className: 'act' }, el('button', { className: 'btn', textContent: a.id ? 'Enregistrer' : 'Ajouter' }));
  const f = el('form', {}, el('div', { className: 'g' }, champ('Nom', 'nom', a.nom, { required: true }), champ('E-mail', 'email', a.email, { type: 'email', required: true }), champ('Téléphone', 'tel', a.tel),
    champ('Adresse', 'adresse', a.adresse, { required: true }), champ('Code postal', 'cp', a.cp, { required: true, pattern: '[0-9]{5}' }), champ('Ville', 'ville', a.ville, { required: true }), champ('Consigne', 'consigne', a.consigne),
    choix('Formule', 'formule', a.formule, { '3 mois': '3 mois', '6 mois': '6 mois', '12 mois': '12 mois' }), a.id ? choix('Statut', 'statut', a.statut, STATUT) : null,
    champ('Prochain envoi', 'prochain', a.prochain, { type: 'date' }),
    choix('Rythme des envois', 'rythme_jours', a.rythme_jours || 0, { 0: 'Date choisie à la main', 7: 'Chaque semaine', 14: 'Toutes les 2 semaines', 28: 'Toutes les 4 semaines', ...([0, 7, 14, 28].includes(a.rythme_jours || 0) ? {} : { [a.rythme_jours]: `Tous les ${a.rythme_jours} jours` }) }),
    a.id ? champ('Virement reçu le', 'virement_le', a.virement_le, { type: 'date' }) : null), act, m);
  formulaire(f, m, async (d) => {
    try { await api('gestion/abonnement', { ...d, id: a.id }, a.id ? 'PATCH' : 'POST'); } catch (x) { if (x.statut === 401) location.reload(); throw x; }
    await rafraichir(a.id); return 'Enregistré.';
  });
  if (a.id) {
    const s = el('button', { type: 'button', className: 'lien', textContent: 'Supprimer définitivement' });
    s.onclick = () => { const oui = el('button', { type: 'button', className: 'btn r p', textContent: `Oui, effacer ${a.nom}` });
      oui.onclick = async () => { oui.disabled = true; try { await api('gestion/supprimer', { id: a.id }); await rafraichir(); } catch (x) { perdu(x, m); oui.disabled = false; } }; s.replaceWith(oui); };
    act.append(s);
  }
  return f;
}
function clients(ouvert) {
  const q = $('chercher').value.trim().toLowerCase();
  const l = D.abonnements.filter((a) => !q || [a.nom, a.ville, a.numero, a.email, a.cp].join(' ').toLowerCase().includes(q));
  $('l-clients').replaceChildren(...l.map((a) => {
    const d = el('details', { className: 'cl' }, el('summary', {}, el('span', {}, el('strong', { textContent: a.nom }), el('br'), a.numero), el('span', { textContent: `${a.adresse}, ${a.cp} ${a.ville}` }), el('span', { textContent: a.formule }),
      el('span', {}, a.prochain ? 'Envoi le ' + jour(a.prochain, court) : 'Pas de date', el('br'), a.virement_le ? 'Virement le ' + jour(a.virement_le, court) : 'Virement non reçu'), el('span', { className: 'st ' + a.statut, textContent: STATUT[a.statut] })));
    d.ontoggle = () => { if (d.open && !d.querySelector('form')) d.append(fiche(a)); };
    if (a.id === ouvert) { d.append(fiche(a)); d.open = true; }
    return d;
  }));
  if (!l.length) $('l-clients').append(el('p', { textContent: q ? 'Aucun client ne correspond.' : 'Pas encore de client. Les demandes faites sur le site arrivent ici.' }));
}
function notes() {
  $('notes').replaceChildren(
    ...(D.emails ? [] : [el('div', { className: 'note', textContent: "L'envoi des e-mails n'est pas encore activé : les clients ne peuvent pas ouvrir leur compte ni recevoir de confirmation." })]),
    ...D.resiliations.map((r) => el('div', { className: 'note act' }, `Résiliation à traiter : ${r.nom}, ${r.email}, référence indiquée « ${r.numero} »`,
      el('button', { className: 'btn p', textContent: "C'est fait", onclick: async (e) => { e.target.disabled = true; await api('gestion/resiliation-traitee', { id: r.id }); rafraichir(); } }))));
}
async function rafraichir(ouvert) { D = await api('gestion/tout'); notes(); livraisons(); clients(ouvert); }

const marche = (m = {}) => { const r = el('div', { className: 'mc' }, champ('Lieu', 'lieu', m.lieu, { required: true }), champ('Date (vide si régulier)', 'date', m.date, { type: 'date' }), champ('Horaires ou jour habituel', 'horaires', m.horaires, { placeholder: 'Samedi, 9 h à 13 h' }),
  el('button', { type: 'button', className: 'btn c', textContent: 'Retirer', onclick: () => r.remove() })); return r; };
const enregistrer = async (plus) => { const c = { ...S.contenu, ...plus }; try { await api('gestion/contenu', c); } catch (x) { if (x.statut === 401) location.reload(); throw x; } S.contenu = c; return 'Enregistré, le site est à jour.'; };

async function reduire(f, max) {
  const i = await createImageBitmap(f, { imageOrientation: 'from-image' }).catch(() => { throw new Error('Cette image ne peut pas être lue. Essayez en JPEG ou PNG.'); });
  const k = Math.min(1, max / Math.max(i.width, i.height)), c = el('canvas', { width: Math.round(i.width * k), height: Math.round(i.height * k) });
  c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
  return max === 900 ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.84);
}
function photos() {
  $('l-photos').replaceChildren(...PHOTOS.map(([cle, nom]) => {
    const inp = el('input', { type: 'file', accept: 'image/*' }), v = S.photos[cle];
    const envoi = async (image) => { $('m-photos').textContent = ''; try { await api('gestion/photo', { cle, image }); S.photos = (await api('site')).photos; photos(); } catch (x) { perdu(x, $('m-photos')); } };
    inp.onchange = async () => { try { await envoi(await reduire(inp.files[0], cle === 'logo' ? 900 : 1400)); } catch (x) { $('m-photos').textContent = x.message; } };
    return el('div', { className: 'boite ph' }, v ? el('img', { src: photo(cle, v), alt: '' }) : null, el('label', {}, nom, inp), v ? el('button', { className: 'lien', textContent: 'Retirer', onclick: () => envoi(null) }) : null);
  }));
}
async function ouvrir() {
  try { D = await api('gestion/tout'); } catch (x) { $('f-entree').hidden = false; if (x.statut !== 401) { $('m-entree').className = 'msg err'; $('m-entree').textContent = x.message; } return; }
  S = await api('site');
  // Les textes d'origine sont lus dans les pages elles-mêmes.
  const d = new DOMParser().parseFromString(await (await fetch('/')).text(), 'text/html');
  for (const r of [d, d.getElementById('p-mentions').content]) for (const e of r.querySelectorAll('[data-t]')) D0[e.dataset.t] ??= e.textContent;
  $('f-entree').hidden = true; $('tout').hidden = $('nav').hidden = false;
  notes(); livraisons(); clients(); photos();
  $('l-marches').replaceChildren(...(S.contenu.marches || []).map(marche));
  const m = el('p', { className: 'msg' }); m.setAttribute('role', 'status');
  $('f-textes').replaceChildren(...TEXTES.map(([k, l, long]) => { const v = S.contenu[k] || D0[k] || ''; return el('label', {}, l, el(long ? 'textarea' : 'input', { name: k, value: v, ...(long && { rows: Math.min(14, 2 + Math.ceil(v.length / 60)) }) })); }),
    el('div', { className: 'act' }, el('button', { className: 'btn', textContent: 'Enregistrer les textes' }), m));
  formulaire($('f-textes'), m, (d) => enregistrer(d));
}
formulaire($('f-marches'), $('m-marches'), () => enregistrer({ marches: [...$('l-marches').children].map((r) => Object.fromEntries([...r.querySelectorAll('input')].map((i) => [i.name, i.value]))) }));
formulaire($('f-entree'), $('m-entree'), async (d) => { await api('gestion/connexion', d); $('f-entree').reset(); await ouvrir(); });
$('plus-marche').onclick = () => $('l-marches').append(marche());
$('chercher').oninput = () => clients();
$('ajouter').onclick = () => { if ($('nouveau')) return; const d = el('details', { className: 'cl', open: true, id: 'nouveau' }, el('summary', {}, el('strong', { textContent: 'Nouveau client' })), fiche({ formule: '3 mois' })); $('l-clients').prepend(d); d.querySelector('input').focus(); };
$('imprimer').onclick = () => print();
$('sortir').onclick = async () => { await api('deconnexion', {}); location.reload(); };
await ouvrir();
},
};

addEventListener('DOMContentLoaded', async () => {
  if (page) {
    const t = $('p-' + page);
    document.title = t.dataset.titre;
    $('p-accueil').replaceWith(t.content.cloneNode(true));
    delete document.documentElement.dataset.page;
    if (page === 'mentions' && location.hash.length > 1) $(location.hash.slice(1))?.scrollIntoView();
  }
  await PAGES[page || 'accueil']();
});
}
