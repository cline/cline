# Phase 5.2 — BF2B TDD Scenario Planner

## Objectif

Proposer une première liste structurée de scénarios de test à partir d'une demande et du contexte Test Intelligence, sans générer ni exécuter de code de test.

## Fonctionnement

Le planificateur déterministe fournit des scénarios nominaux, de validation, de limites, de gestion d'erreur et de non-régression. Il ajoute un scénario de sécurité lorsque la demande contient des indices liés à l'authentification, aux rôles, aux permissions ou aux sessions.

Les frameworks détectés et les fichiers candidats sont repris depuis l'analyse existante. Les propositions sont formulées en Given/When/Then et priorisées.

## Sécurité et limites

- Aucune lecture supplémentaire du code source.
- Aucun code exécutable ou fichier de test créé.
- Aucun test, script ou commande lancé.
- Aucun fichier du projet analysé modifié.
- Les scénarios sont génériques et doivent être revus selon les contrats et règles métier réels.
- Une validation humaine est requise avant toute implémentation.

## Tests

Les tests vérifient les catégories proposées, le scénario de sécurité conditionnel, les limites de taille, la déduplication des fichiers et le format du rapport.
