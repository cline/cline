# Phase 4 — BF2B Intelligent Developer: Development Planner

## Objectif

Ajouter un premier moteur déterministe de planification qui réutilise les rapports BF2B Project Intelligence, Architecture Intelligence et Intelligent Diagnostic.

## Fonctionnement

- Reçoit une demande de développement et les trois rapports d'analyse existants.
- Produit un objectif, un résumé de contexte, une première liste de fichiers à inspecter, des étapes, des risques, une stratégie de test et des critères d'acceptation.
- Met en avant les constats P0/P1 et les imports locaux non résolus sans les présenter comme des défauts confirmés.
- Limite la taille de la demande et le nombre de fichiers proposés pour inspection.
- Formate le résultat pour une lecture humaine.

## Sécurité et limites

- Lecture seule : aucun fichier n'est modifié.
- N'exécute aucune commande et aucun code du projet.
- N'appelle aucun fournisseur IA et ne prétend pas comprendre toute la sémantique du dépôt.
- Les fichiers proposés sont des pistes d'inspection, pas une liste exhaustive.
- Une validation humaine est explicitement requise avant toute implémentation.
- Les diagnostics et scores en entrée sont heuristiques et doivent être confirmés.

## Validation

Les tests unitaires couvrent la génération du plan, la priorisation des fichiers, les risques liés aux analyses tronquées, la limitation de la demande, le formatage et les rapports vides.

## Étape suivante

Après validation de la CI, étudier une intégration VS Code distincte qui permet de saisir une demande et d'afficher le plan dans le canal BF2B, sans déclencher automatiquement de modifications.
