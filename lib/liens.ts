// Reperage des liens dans un texte libre. Partage par le formulaire (refus
// immediat, sous le champ) et par la route /api/contact (refus qui fait foi).
//
// Trois formes : une adresse avec schema, une adresse en `www.`, un domaine suivi
// d'une barre (`exemple.com/x`). Un domaine nu (`exemple.fr`) n'est PAS compte :
// « mon site exemple.fr est lent » est une phrase de prospect, pas un lien.
//
// Chaque branche consomme l'adresse entiere : sinon `https://a.com/x` comptait
// deux fois, une pour le schema et une pour le domaine suivi d'une barre.
const LINK_RE = /\bhttps?:\/\/\S+|\bwww\.\S+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*/gi;

// `match` et non `test` : avec le drapeau `g`, `test` garde une position entre
// deux appels et repond faux une fois sur deux.
export function countLinks(s: string): number {
  return (s.match(LINK_RE) ?? []).length;
}
