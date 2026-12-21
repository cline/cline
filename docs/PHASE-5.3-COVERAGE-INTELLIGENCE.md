# Phase 5.3 — BF2B Test Coverage Intelligence

## Objectif

Analyser les rapports de couverture déjà produits par un projet afin de rendre visibles les métriques de couverture et les lignes non couvertes, sans lancer les tests, scripts ou commandes du projet analysé.

## Formats et emplacements pris en charge

Le module `CoverageIntelligence` lit les premiers rapports compatibles trouvés dans cet ordre :

1. `coverage/lcov.info`
2. `lcov.info`
3. `coverage/coverage-final.json`
4. `coverage-final.json`

Formats :
- **LCOV** : couverture des lignes, fonctions et branches.
- **Istanbul JSON** : couverture des lignes, instructions, fonctions et branches.

Les métriques non fournies par un format sont affichées comme non disponibles lorsque leur dénominateur est nul. Les lignes non couvertes sont listées par fichier.

## Intégration VS Code

La commande **BF2B: Analyze Test Coverage** est disponible dans la palette de commandes (ID : `cline.bf2b.analyzeTestCoverage`).

Elle :
1. vérifie qu'un dossier de projet est ouvert ;
2. lit les rapports existants dans les emplacements pris en charge ;
3. affiche le rapport dans le canal de sortie **BF2B Project Intelligence** ;
4. indique si aucun rapport compatible n'a été trouvé.

## Sécurité et comportement

- Analyse en lecture seule : aucun fichier du projet analysé n'est modifié.
- Aucun test, script, processus ou commande du projet n'est exécuté.
- Les liens symboliques, rapports vides, fichiers non réguliers et rapports dépassant la limite configurée sont ignorés.
- Les chemins de fichiers référencés en dehors de la racine du projet sont rejetés.
- La taille maximale par défaut d'un rapport est de 5 Mio.

## Tests

Les tests unitaires couvrent :
- le parsing LCOV et les lignes non couvertes ;
- le parsing Istanbul JSON et les métriques agrégées ;
- le rejet des chemins hors projet ;
- l'exclusion des liens symboliques et des rapports trop volumineux ;
- le comportement en l'absence de rapport.

## Limites connues

- Seuls LCOV et Istanbul JSON sont pris en charge.
- L'analyse reflète le rapport présent sur disque ; celui-ci peut être obsolète par rapport au code courant.
- La couverture n'est pas recalculée et aucun test n'est exécuté.
- Les métriques LCOV d'instructions ne sont pas disponibles dans ce parseur.
- Les résultats doivent être interprétés avec les outils de couverture du framework concerné.

## Validation

La validation finale de cette phase dépend de la CI GitHub sur le commit d'intégration : build SDK/CLI, vérification TypeScript, lint, compilation de l'extension VS Code et tests unitaires.
