[Version française](fr-Accueil)

<!-- How to use Trafficity, free software that simulates a day of traffic in a Quebec neighbourhood: first steps, scenarios, model, data and file formats. -->

# Trafficity guide

Trafficity is free software for studying road traffic in Quebec. You pick a 1 km by 1 km sector on the map, Trafficity imports its streets from OpenStreetMap and simulates a typical weekday, hour by hour, for cars, bicycles, buses and trucks. You then change the network (close a street, change a direction, adjust a traffic signal, add a bike lane) and compare the result with the current network. Every assumption is visible in the interface and in the report, and you can change it.

The application's interface is in French. These pages quote its labels as they appear on screen, with an English translation in parentheses.

![A Plateau-Mont-Royal sector imported and computed: the map colours each street by its load at 8 a.m.](images/secteur.png)

## The problem it helps with

A traffic question ("if this street becomes one-way, where does the traffic go?") usually needs a paid study, weeks of work and specialised software. Many neighbourhood projects are therefore discussed without any figures. Trafficity gives a first reading in a few minutes, with written assumptions you can change, so that the discussion starts from the same orders of magnitude.

## Who it is for

- Urban planners and transportation engineers who want a first reading of a sector before a detailed study.
- Elected officials and municipal staff who want to see the effect of a closure, a one-way street or a bike lane before discussing it.
- Residents who want to understand what a street project would change in their neighbourhood.
- Students who want to see how a traffic model reaches its results.

## What it does not do

- It does not replace a traffic study signed by an engineer. Results are orders of magnitude.
- It does not simulate walking: the bicycle mode stands for all non-motorised trips.
- Version 1 covers Quebec only. When OpenStreetMap lacks the information, default values follow Quebec's Highway Safety Code (Code de la sécurité routière).
- It downloads no survey and no private schedule: Origin-Destination matrices, GTFS schedules and signal plans are imported from your own files.

## Where to start

1. [Getting started](Getting-started): open the demo or install the application, import a sector, try a scenario.
2. [Scenarios and reports](Scenarios-and-reports): every possible change and how to read the differences.
3. [The model](The-model): what Trafficity computes, with its assumptions and limits.
4. [Data](Data): where streets, counts, schedules and matrices come from, and the file formats.
5. [FAQ and glossary](FAQ-and-glossary): the terms (pcu, capacity, level of service, O-D) and frequent questions.

To suggest an idea, report a bug or send code, see [Contributing](Contributing). To propose a traffic count, see [Community data](Community-data).

## Links

- Web demo: https://trafficity-quebec.vercel.app
- Source code: https://github.com/adryserage/Trafficity
- Releases: https://github.com/adryserage/Trafficity/releases
- Discussions: https://github.com/adryserage/Trafficity/discussions

Trafficity is released under the GNU Affero General Public License v3.0 only (AGPL-3.0-only).
