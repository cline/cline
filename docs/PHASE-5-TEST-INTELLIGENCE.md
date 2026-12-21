# Phase 5 — BF2B Test Intelligence & TDD

## Objectif

Construire une première couche d'intelligence de test qui comprend les conventions de tests déjà présentes dans un dépôt avant de proposer des changements.

## Première brique livrée

Le module `apps/vscode/src/core/workspace/TestIntelligence.ts` fournit :

- un inventaire borné des fichiers source et des fichiers de test ;
- la détection de conventions `.test.*`, `.spec.*`, `_test.go`, `test_*.py` et des dossiers `__tests__`, `tests`, `test` et `spec` ;
- la détection heuristique de frameworks tels que Vitest, Jest, Playwright, Cypress, Mocha, Bun Test, pytest, Go test et Rust test ;
- le repérage de configurations et de scripts de test ;
- une estimation des fichiers source pour lesquels aucun test correspondant n'a été trouvé par nom ;
- un rapport Markdown et une liste explicite des limites.

## Sécurité et limites

- Analyse statique en lecture seule : aucun fichier n'est modifié.
- Aucun script ou test du projet n'est exécuté.
- Les dossiers générés, dépendances et fixtures sont exclus du décompte des tests.
- Le parcours est borné en profondeur et en nombre de fichiers ; les liens symboliques ne sont pas suivis.
- Les correspondances par nom sont heuristiques et peuvent produire des faux positifs ou faux négatifs.
- Le moteur ne mesure pas la couverture de code. Une couverture réelle doit provenir du rapport produit par le runner du projet.
- La détection de frameworks indique des indices présents dans les dépendances, scripts, configurations ou conventions ; elle ne garantit pas que le framework est opérationnel.

## Tests unitaires

Les tests couvrent la détection Vitest, Bun Test, Go test et pytest, l'association des fichiers source et tests, l'exclusion des dossiers générés, les limites de parcours et le format du rapport.

## Intégration VS Code

Le rapport Test Intelligence est intégré à la commande existante **BF2B: Analyze Current Project** :

- l'inventaire des tests s'exécute en parallèle des analyses de projet, d'architecture et de diagnostic ;
- le rapport est ajouté au canal de sortie **BF2B Project Intelligence** ;
- la notification finale indique le nombre de fichiers de test détectés ;
- cette intégration reste en lecture seule et n'exécute aucun test du projet.

## Étape suivante

Après validation de la CI de cette intégration, concevoir un générateur de scénarios TDD qui propose des cas de test à partir d'une demande et du contexte du projet, sans les exécuter ni modifier le code automatiquement.
