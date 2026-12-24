# Phase 3.2 — Intelligent Diagnostic & Risk Prioritization

## Objectif
Transformer les constats heuristiques de Phase 3 en une file de triage compréhensible, sans modifier le code analysé.

## Fonctionnalités
- Priorités P0 à P3 calculées à partir de la gravité et du niveau de confiance.
- Explication de la cause probable et de l'impact à vérifier pour chaque règle connue.
- Tri déterministe : priorité, confiance, chemin puis ligne.
- Indice qualité indicatif borné entre 0 et 100, calculé à partir de pondérations heuristiques.
- Synthèse du niveau de risque et compteurs par priorité.
- Plan de traitement suggéré : examiner P0 puis P1, confirmer le contexte avant toute correction.

## Sécurité et limites
- Lecture seule : aucun fichier n'est modifié et aucun code du projet n'est exécuté.
- Les priorités ne remplacent pas le jugement du développeur.
- Le score n'est ni une certification de qualité, ni un résultat SAST, ni une garantie d'absence de vulnérabilité.
- Les constats de faible confiance sont dépriorisés pour limiter les fausses alertes.
- Le moteur reprend les indices déjà expurgés par le scanner Phase 3.

## Validation
Tests unitaires pour le classement, la dépriorisation liée à la confiance, le score, le rapport vide et les limites du score. La CI GitHub Actions reste la validation d'intégration.
