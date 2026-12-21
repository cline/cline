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

## Intégration VS Code

La commande `BF2B: Plan TDD Scenarios` est disponible dans la palette de commandes. Elle demande une description de la fonctionnalité, exécute l'inventaire Test Intelligence en lecture seule, puis prépare les scénarios Given/When/Then avec les frameworks détectés et les fichiers source sans test correspondant détecté.

Le rapport est affiché dans le canal `BF2B Project Intelligence`. Cette commande n'exécute aucun test, script ou commande et ne modifie aucun fichier du projet analysé.
