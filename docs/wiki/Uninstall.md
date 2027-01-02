[Version française](fr-Desinstaller)

<!-- Remove the Trafficity desktop application from Windows, macOS or Linux, with or without the work and the street cache it keeps on the computer. -->

# Uninstall

The steps below remove the desktop application. The web demo installs nothing: closing the tab is enough.

Uninstalling never touches the `.trafficity` project files you saved yourself, wherever you put them. Keep or delete them by hand.

## Windows

1. Open "Settings", then "Apps", then "Installed apps" (on Windows 10: "Apps & features").
2. Find "Trafficity", click the three dots or the entry, then "Uninstall".
3. In the uninstaller, tick "Delete the application data" to also remove the work kept between sessions (sectors and scenarios) and the cache of downloaded streets. Leave it unticked to find them again after a reinstall.

## macOS

macOS has no uninstaller: you delete the application.

1. Quit Trafficity.
2. In Finder, open "Applications" and drag "Trafficity" to the Trash.
3. Optional, to remove the work kept between sessions and the street cache: in Finder, choose "Go", then "Go to Folder", and delete each of these folders if it exists:
   - `~/Library/Application Support/app.trafficity.desktop`
   - `~/Library/Caches/app.trafficity.desktop`
   - `~/Library/WebKit/app.trafficity.desktop`

## Linux

The AppImage installs nothing: delete the `.AppImage` file.

To remove the work kept between sessions and the street cache too:

```sh
rm -rf ~/.local/share/app.trafficity.desktop ~/.cache/app.trafficity.desktop
```

## See also

- [Getting started](Getting-started): install the application again.
- [VirusTotal](VirusTotal): the antivirus analysis of each installer.
