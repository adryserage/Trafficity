[English version](Uninstall)

<!-- Retirez l'application de bureau Trafficity de Windows, macOS ou Linux, avec ou sans le travail et le cache des rues gardés sur l'ordinateur. -->

# Désinstaller

Les étapes ci-dessous retirent l'application de bureau. La démo web n'installe rien : fermer l'onglet suffit.

La désinstallation ne touche jamais les fichiers de projet `.trafficity` que vous avez enregistrés vous-même, où qu'ils soient. Gardez-les ou supprimez-les à la main.

## Windows

1. Ouvrez « Paramètres », puis « Applications », puis « Applications installées » (sur Windows 10 : « Applications et fonctionnalités »).
2. Trouvez « Trafficity », cliquez sur les trois points ou sur l'entrée, puis sur « Désinstaller ».
3. Dans le programme de désinstallation, cochez « Delete the application data » (supprimer les données de l'application ; ce programme est en anglais) pour retirer aussi le travail gardé d'une session à l'autre (secteurs et scénarios) et le cache des rues téléchargées. Laissez la case vide pour les retrouver après une réinstallation.

## macOS

macOS n'a pas de programme de désinstallation : on supprime l'application.

1. Quittez Trafficity.
2. Dans le Finder, ouvrez « Applications » et glissez « Trafficity » dans la Corbeille.
3. Facultatif, pour retirer le travail gardé d'une session à l'autre et le cache des rues : dans le Finder, choisissez « Aller », puis « Aller au dossier », et supprimez chacun de ces dossiers s'il existe :
   - `~/Library/Application Support/app.trafficity.desktop`
   - `~/Library/Caches/app.trafficity.desktop`
   - `~/Library/WebKit/app.trafficity.desktop`

## Linux

L'AppImage n'installe rien : supprimez le fichier `.AppImage`.

Pour retirer aussi le travail gardé d'une session à l'autre et le cache des rues :

```sh
rm -rf ~/.local/share/app.trafficity.desktop ~/.cache/app.trafficity.desktop
```

## Voir aussi

- [Prise en main](fr-Prise-en-main) : réinstaller l'application.
- [VirusTotal](fr-VirusTotal) : l'analyse antivirus de chaque installateur.
