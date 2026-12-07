[English version](Sector-groups)

# Groupes de secteurs

Un groupe réunit de 2 à 4 secteurs importés qui se touchent et les simule comme un seul réseau. Il sert quand la circulation étudiée traverse le bord d'une case de 1 km : un corridor, un pont, une rue qui se termine dans la case voisine.

## Former un groupe

1. Importez d'abord chaque secteur du groupe, par un clic normal sur sa case (voir [Prise en main](fr-Prise-en-main)).
2. Faites de l'un d'eux le secteur actif.
3. Gardez Ctrl enfoncé (Cmd sur macOS) et cliquez sur un secteur importé voisin. Les deux forment un groupe, que la carte dessine comme une seule zone.
4. Ctrl + clic (Cmd + clic) sur d'autres voisins pour agrandir le groupe, jusqu'à 4 cases. Une case qui ne touche aucune des autres est refusée.

Ctrl + clic sur une case du groupe la retire. Cela ne marche que lorsqu'aucun outil de dessin n'est en cours.

## Ce qui change avec un groupe

- Le groupe apparaît sous « Groupes » dans le panneau latéral, avec ses secteurs et la taille de son réseau. Cliquez dessus pour en faire l'étude active.
- Une seule simulation tourne pour tout le groupe. Les comptages, les modifications de scénario et le calage visent alors le groupe.
- Les modifications de scénario faites dans chaque secteur sont reportées dans le groupe, rue par rue. Quand une modification n'a pas de correspondance ou entre en conflit avec celle d'un autre secteur, un avis sous « Avis sur le groupe actif » nomme le secteur et la rue.
- Un calcul prend plus de temps : de 4 à 7 secondes pour 4 cases, contre moins d'une seconde pour une seule.
- Le groupe est gardé dans le fichier `.trafficity`. Dans la démo web, un groupe ne compte pas dans la limite de 10 secteurs.

## Défaire un groupe

Cliquez sur « Défaire » à côté du groupe. Ses secteurs restent, avec leurs propres scénarios. Retirer l'un de ses secteurs retire aussi le groupe.

## Voir aussi

- [Scénarios et rapports](fr-Scenarios-et-rapports) : les modifications possibles d'un secteur ou d'un groupe.
- [Le modèle](fr-Le-modele) : ce qui est calculé.
