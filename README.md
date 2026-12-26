# games

Små spel byggda med Claude Code.

## Vivvi räddar Pluto

Ett 3D-äventyr i webbläsaren (Three.js). Den elaka veterinären Doktor Spruta har tagit Pluto, och den modiga pomeranianen Vivvi måste bita, skälla och sniffa sig fram för att rädda honom. Bana 1: Huset. Bana 2: Trädgården. Bana 3: Grottan. Bana 4: Snölandet. Bana 5: Gräsplanen.

I bana 3 väljer man själv hjälte: Vivvi (rullar ihop sig och blir osynlig), Pluto (kissar på fiender och gräver hål de ramlar ner i) eller katten Plankton (turbospring med uthållighetsmätare). Grottan är full av lysande kristaller och har en sjö att simma i. Fiender: klätterspindlar, mullvadar som kastar köttbullar och sju studsbollar med röda ögon. Boss: Jättedammsugaren, som har sugit upp en jättestor ost.

Bana 4 är ett snölandskap med snögubbar som kastar snöbollar, igloos och isgrottor med isfladdermöss, stora julgranar, hästar (mata dem med en morot och rid med X) och tomten med släde och sex renar som hjälper dig leta efter den röda osten i säcken. Den nya hjälten Jack, en husky, kan prata (R) och bita jättehårt – även sönder julgranar.

På bana 5 kommer Vivvi med en stor färja till en gräsplan med en jättestor polsk flagga (inget val av hjälte). När hon går av färjan får hon en klätterrustning som gör att hon kan hoppa extra högt och svinga sig i gyllene ringar (X) mellan grenarna i det stora trädet. I toppen finns nyckeln till dörren i marken, som leder ner till en grotta med farligt grönt vatten, små troll som kikar fram bakom stenarna och en kista med den röda osten. Fiender: en liten blå fågel som försöker putta ner Vivvi, apor som kastar bananer och svarta bananer med huggtänder.

Spela: öppna `vivvi-raddar-pluto/index.html` i en webbläsare (kräver internet för Three.js och typsnitt från CDN). Styrs med tangentbord och mus, eller med pekskärm på mobil.

Grafik: `gfx.js` (päls, ljus, skuggor, partiklar och efterbehandling) och `textures.js` (fototexturer, ca 20 MB) måste ligga i samma mapp som `index.html`. Tryck V eller använd knappen i pausmenyn för att välja Auto, Låg, Medel, Hög eller Ultra. Auto sänker kvaliteten om spelet går långsamt. Texturerna och himlarna kommer från Poly Haven (CC0).

## Ninjago

Ett 3D-fightingspel i tredjeperson (Three.js) mot datorstyrda motståndare. På bana 1 är du den svarta ninjan med katana och slåss mot den vita ninjan i en djungelarena omgiven av bambustaket. Från bana 2 väljer du kämpe (ninja, samuraj, kung fu-munk eller robot) och möter en slumpad motståndare på en slumpad arena: djungel, tempelgård, bergstopp, vulkan, neonstad eller strand, var och en med egen musik. Bäst av tre ronder vinner banan, bottarna blir svårare för varje bana och rekordet för flest vunna banor i rad sparas.

Styrning med tangentbord: WASD gå, Shift spring, J slag (tryck tre gånger för kombo), K tungt slag, L block (håll in), mellanslag hopp (två gånger för volt), Q/E rulla, dra med musen för att vrida kameran, Esc paus, M musik av/på. På mobil finns joystick och knappar.

Spela: öppna `ninjago/index.html` i en webbläsare (kräver internet för Three.js och typsnitt från CDN).
