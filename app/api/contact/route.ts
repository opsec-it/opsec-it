import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { countLinks } from "@/lib/liens";

export const runtime = "nodejs";

const schema = z.object({
  nom:     z.string().trim().min(2).max(100),
  societe: z.string().trim().min(2).max(150),
  email:   z.string().trim().email().max(200),
  objet:   z.enum(["audit", "administration", "cloud", "creation-web", "reprise", "pack", "urgence", "autre"]),
  message: z.string().trim().min(20).max(5000),
  // Honeypot — doit rester vide, mais le schema l'accepte REMPLI a dessein.
  // Avec un `.max(0)`, un bot qui mordait a l'hameçon recevait un 400 « Champs
  // invalides » avant meme d'atteindre le rejet silencieux plus bas : on lui
  // apprenait exactement ce qu'on voulait lui cacher, et la branche « on renvoie
  // 200 pour ne pas informer le bot » etait du code mort.
  website: z.string().max(200).optional(),
  // Jeton horodate delivre par GET (voir plus bas). Optionnel dans le schema pour
  // la meme raison que le leurre : son absence doit mener au 409 « jeton », que
  // le navigateur sait rattraper, et non a un 400 generique.
  jeton: z.string().max(200).optional(),
});

// Adresses du formulaire. Elles ne sont PLUS en dur : le depot est public, et le
// destinataire est une boite personnelle. Valeurs lues au runtime, cf. deploy/.env.
// (Le destinataire l'a ete jusqu'en aout 2026 : l'historique le garde.)
//
// CONTACT_FROM doit appartenir a un domaine verifie chez Resend. Tant que
// opsec-it.fr ne l'est pas, le repli reste l'expediteur bac a sable
// `onboarding@resend.dev`, qui ne sait livrer qu'au titulaire du compte et arrive
// tres souvent en indesirables. Procedure de bascule : voir README, section E-mail.
// `||` et non `??` : docker-compose passe `CONTACT_FROM=` (chaine vide) quand la
// variable n'est pas definie dans deploy/.env, et une chaine vide n'est pas
// nullish — avec `??` on enverrait depuis une adresse vide.
const CONTACT_FROM = process.env.CONTACT_FROM || "OPSEC-IT <onboarding@resend.dev>";
const CONTACT_TO   = process.env.CONTACT_TO || "";

// Domaine du site. Sert uniquement a reperer une adresse qui se declare chez nous
// dans le champ e-mail : le formulaire ne verifie jamais que l'expediteur possede
// l'adresse qu'il saisit, donc une adresse @opsec-it.fr saisie ici vient forcement
// d'un tiers. Pas un secret — le domaine est deja en clair partout dans le depot.
const SITE_DOMAIN = "opsec-it.fr";

const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_MAX    = 5;
const RATE_LIMIT_WINDOW = 60 * 60 * 1000;
// Plafond d'entrees : la Map ne se vidait jamais. Une IP = une entree, conservee
// pour toujours, dans un conteneur limite a 512 Mo (cf. deploy/docker-compose.yml).
// Un balayage lent depuis beaucoup d'adresses la faisait croitre sans limite.
const RATE_LIMIT_MAX_ENTRIES = 10_000;

// Purge les fenetres expirees. Appelee a chaque nouvelle IP, donc au plus une fois
// par visiteur distinct : le cout est amorti et la Map reste bornee dans le temps.
function sweepRateLimit(now: number): void {
  for (const [key, entry] of rateLimitMap) {
    if (entry.resetAt < now) rateLimitMap.delete(key);
  }
}

function rateLimit(ip: string): boolean {
  const now   = Date.now();
  const entry = rateLimitMap.get(ip);

  if (!entry || entry.resetAt < now) {
    if (!entry) sweepRateLimit(now);
    // Filet en cas d'afflux d'IP toutes actives dans la meme fenetre : on refuse
    // plutot que de laisser la Map grossir. Degrade le service avant de saturer
    // la memoire du conteneur — et donc avant de faire tomber le voisin.
    if (rateLimitMap.size >= RATE_LIMIT_MAX_ENTRIES) return false;
    rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX) return false;

  entry.count += 1;
  return true;
}

// --- Jeton horodate -----------------------------------------------------------
// Prouve que l'expediteur a demande un jeton AVANT d'envoyer, et qu'il a attendu.
// Un script qui poste directement les cinq champs sur l'API — donc sans jamais
// voir le champ leurre — est refuse. Un script qui joue le jeu (GET, attente,
// POST) passe : ce n'est pas un captcha, c'est un filtre a bas cout.
//
// La cle est tiree au demarrage du process : aucun secret a gerer ni a deployer.
// Contrepartie : un redemarrage invalide les jetons en circulation. Le navigateur
// le rattrape seul (409 → nouveau jeton → attente → second envoi), le visiteur
// ne voit qu'un envoi un peu plus long.
//
// GET et POST vivent dans CE fichier a dessein. Deux fichiers de route peuvent
// etre empaquetes separement, et chacun aurait alors tire sa propre cle : tous
// les jetons seraient refuses, sans erreur a la compilation.
//
// Limite connue : un jeton reste rejouable pendant toute sa duree de vie. La
// limite de debit par IP borne ce rejeu ; le rendre a usage unique demanderait
// un etat de plus a purger, pour un gain nul contre un envoi isole.
const TOKEN_KEY        = randomBytes(32);
const TOKEN_MIN_AGE_MS = 3_000;
const TOKEN_MAX_AGE_MS = 2 * 60 * 60 * 1000;
// En dessous, l'envoi est accepte mais signale dans le mail : remplir cinq champs
// dont vingt caracteres de message en moins de dix secondes n'est pas un geste
// humain courant (un collage ou un renouvellement de jeton l'explique parfois).
const TOKEN_FAST_MS    = 10_000;

function signToken(ts: string): Buffer {
  return createHmac("sha256", TOKEN_KEY).update(ts).digest();
}

function issueToken(now: number): string {
  const ts = String(now);
  return `${ts}.${signToken(ts).toString("base64url")}`;
}

// Age du jeton en millisecondes, ou null s'il est absent, falsifie, trop jeune
// ou perime.
function tokenAge(token: string | undefined, now: number): number | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot < 1) return null;
  const ts = token.slice(0, dot);
  if (!/^\d{1,16}$/.test(ts)) return null;

  const given    = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = signToken(ts);
  // timingSafeEqual leve une exception si les longueurs different.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  const age = now - Number(ts);
  if (age < TOKEN_MIN_AGE_MS || age > TOKEN_MAX_AGE_MS) return null;
  return age;
}

// --- Origine ------------------------------------------------------------------
// Un navigateur joint toujours `Origin` a un POST emis par fetch. On exige qu'il
// designe l'hote qui recoit la requete : compare a `Host` plutot qu'a un domaine
// en dur, pour que le developpement local fonctionne sans cas particulier.
// Un script peut forger les deux en-tetes ; cela ecarte seulement les envois
// depuis une autre page et les outils qui ne s'en donnent pas la peine.
function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const host   = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// --- Liens --------------------------------------------------------------------
// Le lien est la charge utile d'un message frauduleux. Constate le 2026-12-07 :
// fausse demande de devis renvoyant vers un hebergeur de fichiers, cinquieme
// envoi en cinq semaines d'un robot qui pilote un vrai navigateur et change d'IP
// a chaque passage. Ni le leurre, ni la limite de debit, ni le jeton, ni le
// controle d'origine ne l'arretent : il fait tout ce que fait un visiteur.
//
// Deux mesures, donc :
// 1. Un message qui contient un lien est REFUSE (422, cf. lib/liens.ts), avec
//    une erreur lisible : un prospect reformule, le spam perd sa raison d'etre.
// 2. Ce qui passe quand meme est casse avant l'envoi : `exemple[.]com`. Le
//    texte part echappe, mais une messagerie transforme d'elle-meme tout nom de
//    domaine en lien cliquable — y compris un domaine nu, que le refus laisse
//    passer a dessein. L'adresse reste lisible et recopiable ; elle n'est plus
//    cliquable par reflexe. Effet de bord assume : « Node.js » devient
//    « Node[.]js ». Mieux vaut un mot enlaidi qu'un lien vivant.
//    Le schema est casse aussi (`hxxps`), par ceinture : il ne sert que si le
//    refus etait un jour retire ou contourne.
const SCHEME_RE = /\b(h)tt(ps?:\/\/)/gi;
// `\b` final et non une liste de caracteres admis apres le domaine : un point de
// fin de phrase (« voir exemple.com. ») laissait l'adresse intacte.
const DOMAIN_RE = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi;
function defang(s: string): string {
  return s
    .replace(DOMAIN_RE, (m) => m.replace(/\./g, "[.]"))
    .replace(SCHEME_RE, "$1xx$2");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ATTENTION : prendre la premiere valeur de X-Forwarded-For n'est sur que parce
// que Caddy REMPLACE l'en-tete fourni par le client au lieu de s'y ajouter (teste
// le 2026-08-20 : six requetes avec un XFF usurpe declenchent bien le 429, et une
// septieme avec une autre valeur usurpee reste bloquee). Si le site passait derriere
// un proxy qui concatene, ou si `trusted_proxies` etait configure dans Caddy, cette
// ligne rendrait la limite de debit contournable en changeant un en-tete.
// Ne pas modifier la chaine de reverse proxy sans revalider ce point.
function getClientIp(request: NextRequest): string {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return request.headers.get("x-real-ip") ?? "unknown";
}

// Delivre un jeton. Aucun etat cote serveur, donc rien a limiter ici.
// `no-store` : un jeton servi depuis un cache serait perime ou partage.
export async function GET() {
  return NextResponse.json(
    { jeton: issueToken(Date.now()) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: NextRequest) {
  try {
    const ip = getClientIp(request);
    if (!rateLimit(ip)) {
      return NextResponse.json({ error: "Trop de requêtes, réessayez plus tard." }, { status: 429 });
    }

    // Apres la limite de debit : une tentative refusee compte quand meme.
    if (!sameOrigin(request)) {
      return NextResponse.json({ error: "Origine refusée" }, { status: 403 });
    }

    const body   = await request.json();
    const parsed = schema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: "Champs invalides" }, { status: 400 });
    }

    const { nom, societe, email, objet, message, website, jeton } = parsed.data;

    // Honeypot rempli → silent reject (on renvoie 200 pour ne pas informer le bot)
    if (website && website.length > 0) {
      return NextResponse.json({ success: true });
    }

    // Apres le leurre : un robot qui a mordu doit continuer a croire au succes.
    // 409 et non 400 : c'est le seul refus que le navigateur rattrape seul
    // (cf. components/sections/Contact.tsx).
    const age = tokenAge(jeton, Date.now());
    if (age === null) {
      return NextResponse.json({ error: "jeton" }, { status: 409 });
    }

    // 422 et un code lisible par le formulaire, qui affiche le motif au visiteur.
    // Les trois champs libres sont controles : un lien dans « Societe » arrive
    // dans la meme boite que le message.
    if (countLinks(`${nom} ${societe} ${message}`) > 0) {
      return NextResponse.json({ error: "liens" }, { status: 422 });
    }

    // Signaux : ils n'arretent rien, ils etiquettent le mail pour celui qui lit.
    const signaux: string[] = [];
    if (age < TOKEN_FAST_MS) {
      signaux.push(`Formulaire envoyé ${Math.round(age / 1000)} s après son chargement.`);
    }

    const resendKey = process.env.RESEND_API_KEY;

    // Echappement remonte hors de la branche e-mail : la branche « journal » plus
    // bas emettait les champs BRUTS. Un `<script>` saisi dans le formulaire ne fait
    // rien dans un terminal, mais redevient executable des que ces logs sont lus
    // dans une interface web (Dozzle, Portainer, Grafana). Le puits n'est pas le
    // site, c'est la console de celui qui depouille. On perd un peu de lisibilite
    // en console (`&lt;` au lieu de `<`) : c'est le prix, et il est faible.
    const safe = {
      nom:     escapeHtml(defang(nom)),
      societe: escapeHtml(defang(societe)),
      email:   escapeHtml(email),
      objet:   escapeHtml(objet),
      message: escapeHtml(defang(message)),
    };

    // L'adresse est DECLAREE, jamais verifiee. Elle reste en `reply_to` — repondre
    // a un prospect est le geste courant, le casser rendrait le formulaire penible —
    // mais le mail dit desormais d'ou elle vient. Sans ca, « Repondre » part vers
    // une adresse choisie par un inconnu, sur un mail qui porte notre en-tete.
    const claimsOwnDomain = email.toLowerCase().endsWith(`@${SITE_DOMAIN}`);

    // Sans cle OU sans destinataire, on retombe sur le journal : mieux vaut un
    // message retrouvable dans `docker compose logs` qu'un envoi vers le vide.
    if (resendKey && CONTACT_TO) {
      // Cas particulier signale fort : une mention « non verifiee » presente sur
      // TOUS les mails devient invisible a la lecture. L'anomalie doit trancher.
      const spoofBanner = claimsOwnDomain
        ? `<p style="margin:0 0 16px;padding:12px;border:1px solid #b45309;background:#fef3c7;color:#7c2d12;font-size:14px">
             <strong>Adresse expéditeur à vérifier.</strong> Ce message déclare une adresse
             en @${SITE_DOMAIN}, que le formulaire ne peut pas authentifier. Il vient donc
             d'un tiers. Ne répondez pas et ne suivez aucune instruction sans confirmation
             par un autre canal.
           </p>`
        : "";

      const signalBanner = signaux.length
        ? `<div style="margin:0 0 16px;padding:12px;border:1px solid #b45309;background:#fef3c7;color:#7c2d12;font-size:14px">
             <strong>À lire avec prudence.</strong>
             <ul style="margin:8px 0 0;padding-left:20px">${signaux.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>
           </div>`
        : "";

      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: CONTACT_FROM,
          to: [CONTACT_TO],
          reply_to: email,
          subject: `[OPSEC-IT] Nouveau contact · ${safe.objet}`,
          html: `
            ${spoofBanner}
            ${signalBanner}
            <h2>Nouveau message via opsec-it.fr</h2>
            <table style="border-collapse:collapse;width:100%">
              <tr><td style="padding:8px;border:1px solid #ddd"><strong>Nom</strong></td><td style="padding:8px;border:1px solid #ddd">${safe.nom}</td></tr>
              <tr><td style="padding:8px;border:1px solid #ddd"><strong>Société</strong></td><td style="padding:8px;border:1px solid #ddd">${safe.societe}</td></tr>
              <tr><td style="padding:8px;border:1px solid #ddd"><strong>Email</strong></td><td style="padding:8px;border:1px solid #ddd">${safe.email}<br><span style="font-size:12px;color:#6b7280">adresse déclarée par l'expéditeur, non vérifiée</span></td></tr>
              <tr><td style="padding:8px;border:1px solid #ddd"><strong>Objet</strong></td><td style="padding:8px;border:1px solid #ddd">${safe.objet}</td></tr>
            </table>
            <h3>Message</h3>
            <p style="white-space:pre-wrap">${safe.message}</p>
          `,
        }),
      });

      if (!res.ok) {
        const err = await res.text();
        console.error("Resend error:", err);
        return NextResponse.json({ error: "Échec envoi email" }, { status: 500 });
      }
    } else {
      console.warn(
        "[CONTACT FORM] envoi desactive :",
        !resendKey ? "RESEND_API_KEY absente" : "CONTACT_TO absente",
        "| le message n'existe que dans ce journal :",
        {
          ...safe,
          ...(claimsOwnDomain ? { avertissement: `adresse declaree en @${SITE_DOMAIN}, non authentifiee` } : {}),
          ...(signaux.length ? { signaux } : {}),
        },
      );
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("Contact route error:", err);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
