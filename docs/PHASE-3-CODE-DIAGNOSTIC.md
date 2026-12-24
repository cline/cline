# Phase 3 — BF2B Code Diagnostic

## Objectif
Ajouter un diagnostic statique heuristique, en lecture seule, au parcours « BF2B: Analyze Current Project ».

## Contrôles
- Marqueurs TODO, FIXME et HACK.
- Appels console.log/debug/info.
- Usages TypeScript de any.
- Directives @ts-ignore et @ts-nocheck.
- Appels eval et construction dynamique via new Function.
- Appels aux API d’exécution de processus exec/spawn.
- Affectations ressemblant à des identifiants ou secrets codés en dur.

Chaque constat fournit une règle, une gravité, un fichier, une ligne, un indice, un niveau de confiance et une recommandation. Les valeurs ressemblant à des secrets sont masquées dans les indices.

## Limites de sécurité et de portée
- Analyse strictement en lecture seule : aucun fichier n’est modifié.
- Les dossiers de dépendances, de compilation et de contrôle de version sont ignorés.
- Les liens symboliques ne sont pas suivis.
- L’analyse est bornée à 2 000 fichiers, 12 niveaux de profondeur et 256 Ko par fichier par défaut.
- Les fichiers .env sont exclus.
- Les règles sont heuristiques et peuvent produire des faux positifs ou manquer des problèmes.
- Ce module ne remplace pas le compilateur, ESLint, les tests, ni un audit SAST spécialisé.
- Aucun secret détecté n’est affiché en clair.

## Validation
Des tests unitaires couvrent les règles principales, la protection contre l’exposition des valeurs sensibles, l’exclusion de dossiers/fichiers et les limites de scan. L’exécution effective des tests et la compilation doivent être confirmées par la CI GitHub Actions.
