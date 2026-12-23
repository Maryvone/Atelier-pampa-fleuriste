import pg from 'pg';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/* ======== base de données ======== */

pg.types.setTypeParser(1082, (v) => v); // les DATE restent des chaînes AAAA-MM-JJ
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
let pret;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS abonnements (
  id serial PRIMARY KEY,
  numero text UNIQUE NOT NULL,
  nom text NOT NULL, email text NOT NULL, tel text NOT NULL DEFAULT '',
  adresse text NOT NULL, cp text NOT NULL, ville text NOT NULL,
  consigne text NOT NULL DEFAULT '',
  formule text NOT NULL,
  statut text NOT NULL DEFAULT 'demande' CHECK (statut IN ('demande','actif','resilie')),
  prochain date, rythme_jours int NOT NULL DEFAULT 0,
  virement_le date, fin date,
  cree_le timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS abonnements_email ON abonnements (email);
CREATE TABLE IF NOT EXISTS livraisons (
  id serial PRIMARY KEY,
  abonnement_id int NOT NULL REFERENCES abonnements ON DELETE CASCADE,
  date date NOT NULL
);
CREATE TABLE IF NOT EXISTS historique (
  id serial PRIMARY KEY,
  abonnement_id int NOT NULL REFERENCES abonnements ON DELETE CASCADE,
  le timestamptz NOT NULL DEFAULT now(), texte text NOT NULL
);
CREATE INDEX IF NOT EXISTS historique_abo ON historique (abonnement_id);
CREATE TABLE IF NOT EXISTS resiliations (
  id serial PRIMARY KEY, nom text NOT NULL, email text NOT NULL, numero text NOT NULL,
  reconnue boolean NOT NULL, traitee boolean NOT NULL DEFAULT false,
  recue_le timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS jetons (
  empreinte text PRIMARY KEY, email text NOT NULL, expire timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS essais (cle text NOT NULL, le timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS essais_cle ON essais (cle, le);
CREATE TABLE IF NOT EXISTS reglages (cle text PRIMARY KEY, valeur jsonb NOT NULL, maj timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS photos (cle text PRIMARY KEY, type text NOT NULL, donnees bytea NOT NULL, maj timestamptz NOT NULL DEFAULT now());
`;

async function sql(texte, valeurs) {
  // Verrou : deux démarrages simultanés ne créent pas les tables en même temps.
  pret ??= pool.query(`BEGIN; SELECT pg_advisory_xact_lock(7301); ${SCHEMA} COMMIT;`)
    .catch((e) => { pret = undefined; throw e; });
  await pret;
  return (await pool.query(texte, valeurs)).rows;
}
const fermer = () => pool.end();
const lire = async (cle) => (await sql('SELECT valeur, maj FROM reglages WHERE cle=$1', [cle]))[0];
const ecrire = (cle, v) => sql(
  'INSERT INTO reglages (cle, valeur) VALUES ($1,$2) ON CONFLICT (cle) DO UPDATE SET valeur=$2, maj=now()', [cle, JSON.stringify(v)]);

/* ======== outils ======== */

class Refus extends Error {
  constructor(statut, message) { super(message); this.statut = statut; }
}
const empreinte = (s) => createHash('sha256').update(String(s)).digest('hex');
const egal = (a, b) => timingSafeEqual(Buffer.from(empreinte(a)), Buffer.from(empreinte(b)));

/* ---- sessions : cookie signé, illisible par JavaScript ---- */
function secret() {
  const s = process.env.SESSION_SECRET || '';
  if (s.length < 32) throw new Refus(500, 'SESSION_SECRET manquant ou trop court');
  return s;
}
const signer = (t) => createHmac('sha256', secret()).update(t).digest('base64url');
function cookie(nom, donnees, jours) {
  const t = Buffer.from(JSON.stringify({ ...donnees, x: Date.now() + jours * 864e5 })).toString('base64url');
  const sur = process.env.VERCEL || process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${nom}=${t}.${signer(nom + t)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${jours * 86400}${sur}`;
}
const effacer = (nom) => `${nom}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
function session(req, nom) {
  const m = (req.headers.get('cookie') || '').match(new RegExp(`(?:^|; )${nom}=([\\w-]+)\\.([\\w-]+)`));
  if (!m || !egal(m[2], signer(nom + m[1]))) return null;
  const d = JSON.parse(Buffer.from(m[1], 'base64url'));
  return d.x > Date.now() ? d : null;
}

/* ---- limite d'essais ---- */
async function limite(cle, max, minutes) {
  const k = empreinte(cle);
  await sql("DELETE FROM essais WHERE le < now() - interval '1 day'");
  const [{ n }] = await sql(
    "SELECT count(*)::int n FROM essais WHERE cle=$1 AND le > now() - make_interval(mins => $2)", [k, minutes]);
  if (n >= max) throw new Refus(429, 'Trop de demandes, réessayez un peu plus tard.');
  await sql('INSERT INTO essais (cle) VALUES ($1)', [k]);
}
const ip = (req) => (req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();

/* ---- champs ---- */
function texte(o, cle, nom, max = 200, requis = true) {
  const v = String(o?.[cle] ?? '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim();
  if (requis && !v) throw new Refus(400, `Il manque : ${nom}.`);
  if (v.length > max) throw new Refus(400, `Trop long : ${nom}.`);
  return v;
}
function email(o) {
  const v = texte(o, 'email', 'votre e-mail').toLowerCase();
  if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/.test(v)) throw new Refus(400, "Cet e-mail n'a pas l'air valide.");
  return v;
}
function date(v, nom) {
  if (v === null || v === '' || v === undefined) return null;
  const d = new Date(v + 'T00:00:00Z');
  if (!/^\d{4}-\d\d-\d\d$/.test(v) || isNaN(d) || d.toISOString().slice(0, 10) !== v) throw new Refus(400, `Date invalide : ${nom}.`);
  return v;
}
const aujourdhui = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const plusJours = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const enClair = (d) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));

/* ---- e-mails (Resend) ---- */
const emailPret = () => !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
async function envoyer(a, objet, corps, repondreA) {
  if (!emailPret()) {
    if (!process.env.VERCEL && process.env.NODE_ENV !== 'production') { envoyer.journal.push({ a, objet, corps }); return true; }
    console.error('E-mail non envoyé : service non configuré');
    return false;
  }
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [a], subject: objet, text: corps, ...(repondreA && { reply_to: repondreA }) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) console.error('Resend a répondu', r.status);
    return r.ok;
  } catch (e) { console.error('Resend injoignable', e.name); return false; }
}
envoyer.journal = [];

/* ---- Instagram : dernières publications, gardées une heure ---- */
async function instagram() {
  if (!process.env.INSTAGRAM_TOKEN) return [];
  const cache = await lire('insta');
  if (cache && Date.now() - cache.maj < 36e5) return cache.valeur;
  try {
    const appel = async (u) => {
      const r = await fetch(u, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw new Error('Instagram ' + r.status);
      return r.json();
    };
    // Le jeton dure 60 jours : on le prolonge chaque semaine.
    const origine = empreinte(process.env.INSTAGRAM_TOKEN);
    let j = await lire('insta_jeton');
    let jeton = j?.valeur.origine === origine ? j.valeur.jeton : process.env.INSTAGRAM_TOKEN;
    if (j?.valeur.origine !== origine) await ecrire('insta_jeton', { origine, jeton });
    else if (Date.now() - j.maj > 7 * 864e5) {
      const n = await appel('https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=' + encodeURIComponent(jeton));
      jeton = n.access_token;
      await ecrire('insta_jeton', { origine, jeton });
    }
    const d = await appel('https://graph.instagram.com/me/media?fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp&limit=5&access_token=' + encodeURIComponent(jeton));
    const posts = d.data.map((p) => ({
      image: p.media_type === 'VIDEO' ? p.thumbnail_url : p.media_url,
      lien: p.permalink, texte: (p.caption || '').slice(0, 220),
    })).filter((p) => /^https:/.test(p.image || '') && /^https:/.test(p.lien || ''));
    await ecrire('insta', posts);
    return posts;
  } catch (e) {
    console.error('Instagram indisponible :', e.message.replace(/access_token=\S+/g, ''));
    await ecrire('insta', cache?.valeur || []);
    return cache?.valeur || [];
  }
}

/* ======== site ======== */

const FORMULES = ['3 mois', '6 mois', '12 mois'];
const PHOTOS = ['logo', 'atelier', 'photo1', 'photo2', 'photo3', 'photo4', 'photo5'];
const LAURIANNE = () => process.env.EMAIL_LAURIANNE || 'bonjour@atelier-pampa-fleuriste.fr';
const SITE = (req) => process.env.SITE_URL || new URL(req.url).origin;
const signature = '\n\nLaurianne\nAtelier Pampa, Passay\n06 48 20 19 04';

const formule = (v) => { if (!FORMULES.includes(v)) throw new Refus(400, 'Formule inconnue.'); return v; };
const adresse = (b) => {
  const cp = texte(b, 'cp', 'le code postal', 5);
  if (!/^\d{5}$/.test(cp)) throw new Refus(400, 'Le code postal doit avoir 5 chiffres.');
  return { adresse: texte(b, 'adresse', "l'adresse"), cp, ville: texte(b, 'ville', 'la ville', 100), consigne: texte(b, 'consigne', 'la consigne', 300, false) };
};
const vueClient = ({ id, numero, nom, adresse, cp, ville, consigne, formule, statut, prochain, virement_le, fin }) =>
  ({ id, numero, nom, adresse, cp, ville, consigne, formule, statut, prochain, virement_le, fin });

async function creer(b, plus = {}) {
  const a = adresse(b);
  const v = [texte(b, 'nom', 'votre nom', 120), email(b), texte(b, 'tel', 'le téléphone', 30, false), a.adresse, a.cp, a.ville, a.consigne,
    formule(b.formule), plus.statut || 'demande', plus.prochain || null, plus.rythme || 0];
  for (let i = 0; ; i++) try {
    const numero = 'AP-' + randomInt(1e5, 1e6);
    return (await sql(`INSERT INTO abonnements (numero,nom,email,tel,adresse,cp,ville,consigne,formule,statut,prochain,rythme_jours)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`, [numero, ...v]))[0];
  } catch (e) { if (e.code !== '23505' || i > 5) throw e; }
}
const noter = async (id, ...textes) => { for (const t of textes) await sql('INSERT INTO historique (abonnement_id,texte) VALUES ($1,$2)', [id, t.slice(0, 400)]); };
// Compare avant / après pour écrire l'historique en français.
function ecarts(a, b) {
  const d = (x) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(x + 'T00:00:00Z')), t = [];
  if (a.statut !== b.statut) t.push({ demande: 'Remis en attente', actif: a.statut === 'resilie' ? 'Abonnement repris' : 'Abonnement validé', resilie: 'Abonnement résilié' }[b.statut]);
  if (a.formule !== b.formule) t.push(`Formule changée : ${a.formule} → ${b.formule}`);
  if (a.virement_le !== b.virement_le && b.virement_le) t.push(`Virement reçu le ${d(b.virement_le)}`);
  if (a.prochain !== b.prochain && b.prochain) t.push(`Prochain envoi fixé au ${d(b.prochain)}`);
  if (['adresse', 'cp', 'ville'].some((k) => a[k] !== b[k])) t.push(`Nouvelle adresse : ${b.adresse}, ${b.cp} ${b.ville}`);
  return t;
}
async function resilier(a, par) {
  const [r] = await sql(`UPDATE abonnements SET statut='resilie', fin=$2, prochain=NULL WHERE id=$1 AND statut<>'resilie' RETURNING *`, [a.id, aujourdhui()]);
  if (r) await noter(a.id, `Abonnement résilié ${par}`);
  return r;
}
const confirmation = (nom, numero, fin) => `Bonjour ${nom},\n\nVotre demande de résiliation est bien reçue.\n\nAbonnement : ${numero}\n${fin
  ? `Date de fin : ${enClair(fin)}\nLa résiliation est gratuite.\n\nSi vous avez déjà réglé un bouquet à venir, je vous contacte pour vous le livrer ou vous le rembourser.`
  : "Je n'ai pas retrouvé cet abonnement automatiquement : je vérifie et je vous confirme la date de fin par e-mail."}${signature}`;

const R = {
  /* ---- public ---- */
  'GET site': async () => {
    const [c, photos, insta] = await Promise.all([lire('contenu'), sql('SELECT cle, extract(epoch FROM maj)::bigint::text v FROM photos'), instagram()]);
    return { contenu: c?.valeur || {}, photos: Object.fromEntries(photos.map((p) => [p.cle, p.v])), insta };
  },
  'POST demande': async ({ req, b }) => {
    if (b.site_web) return { ok: true }; // champ piège à robots
    await limite('demande' + ip(req), 5, 60);
    const a = await creer(b);
    const recap = `Bouquet ${a.formule}\n${a.nom}\n${a.adresse}, ${a.cp} ${a.ville}`;
    await envoyer(LAURIANNE(), `Nouvelle demande d'abonnement : ${a.nom}`, `${recap}\n${a.email} ${a.tel}\n${a.consigne}\n\nRépondez à ce message avec votre RIB et la référence ${a.numero}.\nÀ valider ici : ${SITE(req)}/gestion`, a.email);
    await envoyer(a.email, 'Votre demande est bien arrivée', `Bonjour ${a.nom},\n\nMerci ! Voici votre demande :\n\n${recap}\n\nJe vous réponds vite avec mon RIB. Votre référence de virement : ${a.numero}\n\nVotre compte : ${SITE(req)}/compte${signature}`, LAURIANNE());
    return { ok: true, numero: a.numero };
  },
  'POST resiliation': async ({ req, b }) => {
    await limite('resil' + ip(req), 5, 60);
    const nom = texte(b, 'nom', 'votre nom', 120), mel = email(b), numero = texte(b, 'numero', "le numéro d'abonnement", 20).toUpperCase();
    const [a] = await sql('SELECT * FROM abonnements WHERE numero=$1 AND email=$2', [numero, mel]);
    const r = a && await resilier(a, 'depuis le formulaire du site');
    const fin = r?.fin || a?.fin || null;
    await sql('INSERT INTO resiliations (nom,email,numero,reconnue,traitee) VALUES ($1,$2,$3,$4,$4)', [nom, mel, numero, !!a]);
    await envoyer(LAURIANNE(), `Résiliation : ${nom}`, `${nom}\n${mel}\nAbonnement ${numero}\n${a ? 'Résilié automatiquement.' : 'Numéro ou e-mail non reconnu : à traiter à la main.'}`, mel);
    await envoyer(mel, 'Votre demande de résiliation', confirmation(nom, numero, fin), LAURIANNE());
    return { ok: true }; // même réponse dans tous les cas : ne révèle pas qui est client
  },
  'POST connexion': async ({ req, b }) => {
    const mel = email(b);
    await limite('lien' + ip(req), 10, 60);
    await limite('lien' + mel, 3, 15);
    if (!emailPret() && process.env.VERCEL) throw new Refus(503, "L'envoi des e-mails n'est pas encore activé.");
    if ((await sql('SELECT 1 FROM abonnements WHERE email=$1 LIMIT 1', [mel])).length) {
      const jeton = randomBytes(32).toString('base64url');
      await sql('DELETE FROM jetons WHERE expire < now()');
      await sql("INSERT INTO jetons VALUES ($1,$2, now() + interval '30 minutes')", [empreinte(jeton), mel]);
      await envoyer(mel, 'Votre lien de connexion', `Bonjour,\n\nVoici votre lien pour ouvrir votre compte. Il marche une fois, pendant 30 minutes :\n\n${SITE(req)}/compte#${jeton}\n\nSi vous n'avez rien demandé, ignorez ce message.${signature}`);
    }
    return { ok: true };
  },
  'POST session': async ({ req, b, cookies }) => {
    await limite('session' + ip(req), 20, 60);
    const [j] = await sql('DELETE FROM jetons WHERE empreinte=$1 AND expire > now() RETURNING email', [empreinte(texte(b, 'jeton', 'le lien'))]);
    if (!j) throw new Refus(401, 'Ce lien a expiré ou a déjà servi. Demandez-en un nouveau.');
    cookies.push(cookie('client', { e: j.email }, 30));
    return { ok: true };
  },
  'POST deconnexion': async ({ cookies }) => { cookies.push(effacer('client'), effacer('gestion')); return { ok: true }; },
  'POST gestion/connexion': async ({ req, b, cookies }) => {
    const attendu = process.env.ADMIN_PASSWORD || '';
    if (attendu.length < 12) throw new Refus(500, 'ADMIN_PASSWORD manquant ou trop court (12 caractères minimum).');
    await limite('gestion' + ip(req), 8, 15);
    if (!egal(String(b.motdepasse ?? ''), attendu)) throw new Refus(401, 'Mot de passe incorrect.');
    cookies.push(cookie('gestion', { v: empreinte(attendu).slice(0, 12) }, 7));
    return { ok: true };
  },

  /* ---- compte client ---- */
  'GET moi': async ({ mel }) => ({ email: mel, abonnements: (await sql('SELECT * FROM abonnements WHERE email=$1 ORDER BY id DESC', [mel])).map(vueClient) }),
  'PATCH moi': async ({ mel, b }) => {
    const a = adresse(b), f = formule(b.formule);
    const [avant] = await sql("SELECT * FROM abonnements WHERE id=$1 AND email=$2 AND statut<>'resilie'", [Number(b.id) || 0, mel]);
    if (!avant) throw new Refus(404, 'Abonnement introuvable.');
    const [r] = await sql('UPDATE abonnements SET adresse=$2,cp=$3,ville=$4,consigne=$5,formule=$6 WHERE id=$1 RETURNING *', [avant.id, a.adresse, a.cp, a.ville, a.consigne, f]);
    const change = ['adresse', 'cp', 'ville', 'consigne', 'formule'].filter((k) => avant[k] !== r[k]);
    await noter(r.id, ...ecarts(avant, r).map((t) => t + ' (par le client)'));
    if (change.length) await envoyer(LAURIANNE(), `Abonnement modifié : ${r.nom}`, `${r.numero}\n` + change.map((k) => `${k} : ${avant[k] || 'vide'} → ${r[k] || 'vide'}`).join('\n'), mel);
    return vueClient(r);
  },
  'POST moi/resilier': async ({ mel, b }) => {
    const [a] = await sql('SELECT * FROM abonnements WHERE id=$1 AND email=$2', [Number(b.id) || 0, mel]);
    if (!a) throw new Refus(404, 'Abonnement introuvable.');
    const r = await resilier(a, 'par le client, depuis son compte');
    if (r) {
      await sql('INSERT INTO resiliations (nom,email,numero,reconnue,traitee) VALUES ($1,$2,$3,true,true)', [a.nom, mel, a.numero]);
      await envoyer(LAURIANNE(), `Résiliation : ${a.nom}`, `${a.numero}, bouquet ${a.formule}\nRésilié depuis le compte client.`, mel);
      await envoyer(mel, 'Votre demande de résiliation', confirmation(a.nom, a.numero, r.fin), LAURIANNE());
    }
    return vueClient(r || a);
  },

  /* ---- gestion ---- */
  'GET gestion/tout': async () => ({
    abonnements: await sql(`SELECT a.*, (SELECT count(*)::int FROM livraisons l WHERE l.abonnement_id=a.id) livres FROM abonnements a
      ORDER BY (statut='demande') DESC, (statut='resilie'), prochain NULLS LAST, nom`),
    resiliations: await sql('SELECT * FROM resiliations WHERE NOT traitee ORDER BY id DESC'),
    aujourdhui: aujourdhui(), emails: emailPret(), insta: !!process.env.INSTAGRAM_TOKEN,
  }),
  'POST gestion/abonnement': async ({ b }) => {
    const r = await creer(b, { statut: 'actif', prochain: date(b.prochain, 'prochain envoi'), rythme: rythme(b) });
    await noter(r.id, ...ecarts({ ...r, prochain: null }, r));
    return r;
  },
  'PATCH gestion/abonnement': async ({ b }) => {
    const a = adresse(b), statut = String(b.statut);
    if (!['demande', 'actif', 'resilie'].includes(statut)) throw new Refus(400, 'Statut inconnu.');
    const [avant] = await sql('SELECT * FROM abonnements WHERE id=$1', [Number(b.id) || 0]);
    const [r] = await sql(`UPDATE abonnements SET nom=$2,email=$3,tel=$4,adresse=$5,cp=$6,ville=$7,consigne=$8,formule=$9,statut=$10::text,
      prochain=CASE WHEN $10::text='resilie' THEN NULL ELSE $11::date END, rythme_jours=$12, virement_le=$13,
      fin=CASE WHEN $10::text='resilie' THEN COALESCE(fin,$14::date) ELSE NULL END WHERE id=$1 RETURNING *`,
      [Number(b.id) || 0, texte(b, 'nom', 'le nom', 120), email(b), texte(b, 'tel', 'le téléphone', 30, false), a.adresse, a.cp, a.ville, a.consigne,
        formule(b.formule), statut, date(b.prochain, 'prochain envoi'), rythme(b), date(b.virement_le, 'virement'), aujourdhui()]);
    if (!r) throw new Refus(404, 'Client introuvable.');
    if (avant) await noter(r.id, ...ecarts(avant, r));
    return r;
  },
  'GET gestion/historique': async ({ req }) => {
    const id = Number(new URL(req.url).searchParams.get('id')) || 0;
    return sql(`SELECT to_char(le AT TIME ZONE 'Europe/Paris','YYYY-MM-DD') jour, texte FROM (
      SELECT le, id, texte FROM historique WHERE abonnement_id=$1
      UNION ALL SELECT (date + time '12:00') AT TIME ZONE 'Europe/Paris', id, 'Bouquet livré' FROM livraisons WHERE abonnement_id=$1
      UNION ALL SELECT cree_le, 0, 'Abonnement créé, référence ' || numero FROM abonnements WHERE id=$1) h ORDER BY 1 DESC, le DESC, id DESC LIMIT 200`, [id]);
  },
  'POST gestion/resilier': async ({ b }) => {
    const [a] = await sql('SELECT * FROM abonnements WHERE id=$1', [Number(b.id) || 0]);
    if (!a) throw new Refus(404, 'Client introuvable.');
    const r = await resilier(a, 'par Laurianne');
    if (!r) throw new Refus(409, 'Cet abonnement est déjà résilié.');
    const prevenu = emailPret() && await envoyer(a.email, 'Votre abonnement est résilié', `Bonjour ${a.nom},\n\nVotre abonnement ${a.numero} est résilié, sans frais.\nDate de fin : ${enClair(r.fin)}\n\nSi vous avez déjà réglé un bouquet à venir, je vous contacte pour vous le livrer ou vous le rembourser.${signature}`, LAURIANNE());
    return { ok: true, prevenu };
  },
  'POST gestion/livre': async ({ b }) => {
    // Un double appui ne compte qu'une livraison : la date affichée doit encore être la bonne.
    const prevu = date(b.prochain, 'livraison');
    const [r] = await sql(`WITH u AS (UPDATE abonnements SET prochain = CASE WHEN rythme_jours>0 THEN $2::date + rythme_jours ELSE NULL END
      WHERE id=$1 AND prochain=$2::date AND statut='actif' RETURNING *), l AS (INSERT INTO livraisons (abonnement_id,date) SELECT id,$3::date FROM u) SELECT * FROM u`,
      [Number(b.id) || 0, prevu, aujourdhui()]);
    if (!r) throw new Refus(409, 'Cette livraison est déjà notée.');
    return r;
  },
  'POST gestion/supprimer': async ({ b }) => { await sql('DELETE FROM abonnements WHERE id=$1', [Number(b.id) || 0]); return { ok: true }; },
  'POST gestion/resiliation-traitee': async ({ b }) => { await sql('UPDATE resiliations SET traitee=true WHERE id=$1', [Number(b.id) || 0]); return { ok: true }; },
  'POST gestion/contenu': async ({ b }) => {
    const propre = {};
    for (const [k, v] of Object.entries(b)) {
      if (!/^[a-z0-9_]{1,30}$/i.test(k)) throw new Refus(400, 'Champ inconnu.');
      if (k === 'marches') {
        if (!Array.isArray(v) || v.length > 60) throw new Refus(400, 'Liste de marchés invalide.');
        propre.marches = v.map((m) => ({ lieu: texte(m, 'lieu', 'le lieu du marché', 120), date: date(m.date, 'marché') || '', horaires: texte(m, 'horaires', 'les horaires', 120, false) }));
      } else propre[k] = texte(b, k, k, 4000, false);
    }
    await ecrire('contenu', propre);
    return { ok: true };
  },
  'POST gestion/photo': async ({ b }) => {
    if (!PHOTOS.includes(b.cle)) throw new Refus(400, 'Emplacement inconnu.');
    if (!b.image) { await sql('DELETE FROM photos WHERE cle=$1', [b.cle]); return { ok: true }; }
    const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(b.image);
    if (!m) throw new Refus(400, "Ce format d'image n'est pas accepté.");
    const d = Buffer.from(m[2], 'base64');
    if (d.length > 2.5e6) throw new Refus(413, 'Image trop lourde.');
    await sql('INSERT INTO photos (cle,type,donnees) VALUES ($1,$2,$3) ON CONFLICT (cle) DO UPDATE SET type=$2, donnees=$3, maj=now()', [b.cle, 'image/' + m[1], d]);
    return { ok: true };
  },
};
function rythme(b) {
  const n = Number(b.rythme_jours || 0);
  if (!Number.isInteger(n) || n < 0 || n > 366) throw new Refus(400, 'Rythme invalide.');
  return n;
}

async function traiter(req) {
  const cookies = [];
  const rep = (d, status = 200) => {
    const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    for (const c of cookies) h.append('set-cookie', c);
    return new Response(JSON.stringify(d), { status, headers: h });
  };
  try {
    const url = new URL(req.url), r = url.searchParams.get('r') || '';
    if (req.method === 'GET' && r === 'photo') {
      const [p] = await sql('SELECT type, donnees FROM photos WHERE cle=$1', [url.searchParams.get('cle')]);
      return p ? new Response(p.donnees, { headers: { 'content-type': p.type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } }) : new Response(null, { status: 404 });
    }
    const cle = `${req.method} ${r}`;
    if (!Object.hasOwn(R, cle)) throw new Refus(404, 'Page introuvable.');
    let b = {};
    if (req.method !== 'GET') {
      const origine = req.headers.get('origin');
      if (origine && new URL(origine).host !== (req.headers.get('x-forwarded-host') || req.headers.get('host'))) throw new Refus(403, 'Origine refusée.');
      if (!(req.headers.get('content-type') || '').startsWith('application/json')) throw new Refus(415, 'Format refusé.');
      b = await req.json().catch(() => null);
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refus(400, 'Demande illisible.');
    }
    const ctx = { req, b, cookies };
    if (r === 'moi' || r.startsWith('moi/')) {
      ctx.mel = session(req, 'client')?.e;
      if (!ctx.mel) throw new Refus(401, 'Connectez-vous pour continuer.');
    }
    if (r.startsWith('gestion/') && r !== 'gestion/connexion') {
      const s = session(req, 'gestion'); // changer le mot de passe ferme les sessions ouvertes
      if (!s || s.v !== empreinte(process.env.ADMIN_PASSWORD || '').slice(0, 12)) throw new Refus(401, 'Connectez-vous pour continuer.');
    }
    return rep(await R[cle](ctx));
  } catch (e) {
    if (e instanceof Refus) return rep({ erreur: e.message }, e.statut);
    console.error(e);
    return rep({ erreur: 'Un souci technique est survenu, réessayez dans un instant.' }, 500);
  }
}
export const GET = traiter, POST = traiter, PATCH = traiter;
export { sql, fermer, envoyer };
