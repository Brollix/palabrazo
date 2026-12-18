# Dictionary

`words.txt.gz` holds every valid word, one per line, in uppercase and without accents (Ñ is kept). `tools/build-dict.js` builds it from:

| File | Contents |
| --- | --- |
| `source/` | Spanish Hunspell dictionaries for Spain (`es`) and Argentina (`es-AR`), unmodified |
| `add.txt` | Words missing from those dictionaries |
| `remove.txt` | Abbreviations, acronyms and prefixes to leave out |

The script expands the Hunspell affix rules and adds *voseo* forms, attached pronouns and regular diminutives.

## Bot levels

`levels.txt.gz` holds the words the bots know at each level: 3,000, 8,000 or 20,000 dictionary entries, with all their forms. An adult uses some 6,000 to 10,000 words and understands some 15,000 to 30,000. `tools/build-levels.js` ranks the entries by how often their forms appear in Spanish film and TV subtitles, using the word counts in [hermitdave/FrequencyWords](https://github.com/hermitdave/FrequencyWords) (`content/2018/es/es_full.txt`, from OpenSubtitles). That list is not kept here: download it and pass its path to the script.

## Credits and license

The files in `source/` are version 2.8 of the Spanish spell-checking dictionary for LibreOffice and Apache OpenOffice, created by Santiago Bosio and [many contributors](source/es.license). They were taken from [wooorm/dictionaries](https://github.com/wooorm/dictionaries).

They are offered under a choice of three licenses: [GPL 3.0](https://www.gnu.org/licenses/gpl-3.0.html) or later, [LGPL 3.0](https://www.gnu.org/licenses/lgpl-3.0.html) or later, or [MPL 1.1](https://www.mozilla.org/en-US/MPL/1.1/) or later. The original notices are in `source/es.license` and `source/es-AR.license`.

`words.txt.gz` is derived from them and is available under the same three licenses.

`levels.txt.gz` is also derived from the FrequencyWords counts by Hermit Dave, which are under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), so it is offered under CC BY-SA 4.0 as well.
