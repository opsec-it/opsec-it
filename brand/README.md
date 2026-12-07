# Identité OPSEC-IT

Logo vectoriel : bouclier et réseau de trois nœuds (repris de l'icône du site),
nom en Inter ExtraBold avec « -IT » en orange. Texte converti en tracés : aucun
fichier ne dépend d'une police installée.

| Fichier | Usage |
|---|---|
| `opsec-it-logo-clair.svg` | Fond clair (documents, PDF) |
| `opsec-it-logo-sombre.svg` | Fond sombre (site, mail, réseaux) |
| `opsec-it-logo-sombre-fond.svg` | Avec son propre fond bleu nuit |
| `opsec-it-icone.svg` | Icône seule, fond transparent |
| `opsec-it-icone-fond.svg` | Icône d'application, carré arrondi bleu nuit |
| `dolibarr/opsec-it-logo.png` | Dolibarr › Société/Organisation › Logo (1200×312) |
| `dolibarr/opsec-it-logo-carre.png` | Dolibarr › Société/Organisation › Logo (carré) (512×512) |

Couleurs : bleu nuit `#0D1B2A`, orange `#D2742F`.

Dolibarr reçoit des PNG : ses miniatures et ses PDF gèrent mal le SVG.

Régénérer : `uvx --with fonttools --with brotli python -I gen.py . <inter-800.woff2>`,
puis exporter les PNG (par exemple `inkscape <svg> --export-type=png --export-width=1200`).

Ces fichiers relèvent de la marque : ils ne sont pas couverts par la licence AGPL
du dépôt (voir le README principal).
