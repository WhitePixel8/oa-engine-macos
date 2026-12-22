function genreGroup(family, genres) {
  return genres.map(([name, prompt, parent, aliases]) => ({
    family,
    name,
    prompt: prompt || ("A recorded track in the " + name + " genre" + (parent ? ", a subgenre of " + parent : "") + ", with its characteristic rhythm, instrumentation, production texture, and arrangement."),
    ...(parent ? { parent } : {}),
    ...(aliases?.length ? { aliases } : {})
  }));
}

const GENRE_BASE_TAXONOMY = [
  ...genreGroup("House", [
    ["House", "A house DJ track: a steady four-on-the-floor kick, repeating syncopated bass groove, dance percussion, and club arrangement."],
    ["Deep house", "A deep house DJ track: a warm rounded bass, soft four-on-the-floor kick, lush soulful chords, restrained percussion, and a relaxed late-night groove.", "House", ["DeepHouse", "Дип хаус"]],
    ["Tech house", "A tech house DJ track: a firm four-on-the-floor house kick, tight shuffled hi-hats, sparse stabs, crisp percussion, and a prominent syncopated bass groove; less melodic than progressive house and less relentless than techno.", "House"],
    ["Melodic House", "A melodic house club track: a rolling house kick and bass with expressive evolving chords, emotional synth motifs, and long melodic builds.", "House"],
    ["Progressive house", "A progressive house DJ track: a steady house pulse with gradual layer changes, long harmonic builds, and a spacious melodic arrangement.", "House"],
    ["Afro house", "An Afro house DJ production: a four-on-the-floor house kick, layered polyrhythmic hand drums, shakers, rolling bass, and an extended club groove; distinguish it from Afrobeats, amapiano, and Afro-pop.", "House"],
    ["Indie Dance", "An electronic indie dance club track: a dark disco or four-on-the-floor pulse, hypnotic synth bass, moody melodic synthesizers, and alternative vocal or guitar textures; not indie rock.", "House"],
    ["Organic house", "An organic house DJ track: a relaxed steady house beat, earthy acoustic-sounding percussion, hand drums, natural textures, and warm atmospheric layers.", "House"],
    ["Soulful house", "A soulful house track: a steady four-on-the-floor beat, gospel-influenced piano or organ chords, expressive vocals, and a warm bass groove.", "House"],
    ["Classic house", "A classic Chicago or New York house track: a four-on-the-floor drum-machine beat, soulful piano or organ stabs, sampled vocals, and a swinging bass groove.", "House"],
    ["Vocal house", "A vocal house DJ track: a steady four-on-the-floor groove with prominent sung hooks, house bass, and club-oriented electronic production.", "House"],
    ["Minimal deep tech", "A minimal deep-tech club track: a steady house kick, very sparse arrangement, subtle micro-percussion changes, and a deep restrained rolling bass.", "House", ["Minimal / Deep Tech", "Minimal Deeptech", "Минимал дип тек"]],
    ["Acid house", "An acid house track: a steady four-on-the-floor beat with a squelching resonant TB-303-style bass sequence and repetitive electronic groove.", "House"],
    ["Bass House", "A bass house DJ track: a punchy four-on-the-floor house beat with a loud distorted or wobbling bass drop and modern club sound design.", "House"],
    ["Future House", "A future house track: a four-on-the-floor beat with elastic modulated bass, bright synthetic chords, and polished festival-club production.", "House"],
    ["Slap House", "A slap house track: a pop-oriented four-on-the-floor beat with a short plucky or slapped synth-bass hook and bright vocals.", "House"],
    ["Funky House", "A funky house DJ track: a four-on-the-floor kick, syncopated bass, rhythmic guitar or brass chops, and an upbeat funk-derived groove.", "House"],
    ["Jackin House", "A jackin house track: a swinging four-on-the-floor beat, chopped sampled riffs, shuffled percussion, and a bouncy syncopated bassline.", "House"],
    ["Piano House", "A piano house track: a steady house kick and bass with prominent bright piano chords or riffs and an uplifting club groove.", "House"],
    ["Gospel House", "A gospel house track: a four-on-the-floor house groove with choir, gospel vocal, organ, or uplifting call-and-response harmony.", "House"],
    ["Latin House", "A Latin house DJ track: a steady house kick and bass combined with Latin percussion, clave, congas, or Spanish-language vocal phrases.", "House"],
    ["Tribal House", "A tribal house track: a steady four-on-the-floor house kick, dense repeating toms and hand drums, polyrhythmic percussion, and a hypnotic club groove; not a live world-music recording.", "House"],
    ["Electro House", "An electro house track: a strong four-on-the-floor dance kick with aggressive, buzzy, distorted synth leads and energetic drops.", "House"],
    ["Hard House", "A hard house track: a fast forceful four-on-the-floor beat, hard clipped kick, energetic rave stabs, and driving club percussion.", "House"],
    ["UK House", "A UK house track: a four-on-the-floor house beat with syncopated UK garage swing, chopped vocal samples, and a weighty bass groove.", "House"],
    ["Microhouse", "A microhouse track: a minimal house pulse built from tiny clicks, chopped samples, detailed micro-percussion, and subtle low-end movement.", "House"],
    ["Lo-fi house", "A lo-fi house track: a steady house beat and warm bass presented with dusty samples, softened transients, tape noise, or intentionally rough texture.", "House"],
    ["Melodic Tech House", "A melodic tech-house track: a tight tech-house kick and bass groove with a repeating melodic synth hook, balancing sparse percussion and club melody.", "Tech house"],
    ["Minimal Tech House", "A minimal tech-house track: a stripped four-on-the-floor beat, dry shuffled percussion, and a short repetitive bass motif with few melodic layers.", "Tech house"],
    ["Deep Tech", "A deep-tech DJ track: minimal house drums, subdued deep bass, subtle shuffled percussion, and small evolving details rather than a large melodic hook.", "Tech house", ["DeepTech", "Дип тек"]],
    ["Afro Tech", "An Afro-tech DJ track: a firm electronic house kick, dark driving synth bass, crisp layered Afro-derived percussion, and a tougher hypnotic club arrangement; not Afrobeats.", "Afro house"],
    ["Afro Dark", "A dark Afro-house track: a deep four-on-the-floor kick, ominous low synths, tense repeated motifs, and shadowy polyrhythmic hand percussion.", "Afro house"],
    ["Afro Deep House", "An Afro deep-house track: a soft deep house kick and warm bass, spacious chords, and restrained layered African-inspired percussion.", "Afro house"],
    ["Afro Progressive", "An Afro progressive-house track: a steady house pulse, layered hand drums, and long gradual melodic builds that add percussion and synth layers over time.", "Afro house"],
    ["Indie Tech", "An indie-tech club track: a dark restrained four-on-the-floor groove, gritty or hypnotic synth bass, alternative melodic textures, and minimal tech-house percussion.", "Indie Dance"],
    ["Dark Disco", "A dark disco track: a steady disco or four-on-the-floor pulse, shadowy analog synth bass, post-punk textures, and moody alternative vocals.", "Indie Dance"]
  ]),
  ...genreGroup("Techno", [
    ["Techno", "A techno DJ production: a persistent driving four-on-the-floor kick, machine-like electronic percussion, hypnotic repetition, and synthetic textures."],
    ["Melodic techno", "A melodic techno track: a firm driving techno kick, dark pulsing bass, and evolving minor-key synth motifs with long tension-building sections.", "Techno"],
    ["Hypnotic techno", "A hypnotic techno track: a relentless steady kick, repetitive loop-based percussion, subtle timbral changes, and a trance-like minimal arrangement.", "Techno", ["Techno (Raw / Deep / Hypnotic)"]],
    ["Peak time techno", "A peak-time techno track: a loud forceful kick, high-energy driving percussion, and bold synth builds designed for a club climax.", "Techno", ["Techno (Peak Time / Driving)"]],
    ["Detroit techno", "A Detroit techno track: a machine-driven four-on-the-floor groove with syncopated rhythms, futuristic metallic synths, and soulful or sci-fi textures.", "Techno"],
    ["Acid techno", "An acid techno track: a pounding repetitive techno kick with distorted resonant 303-style synth sequences and raw underground energy.", "Techno"],
    ["Hard techno", "A hard techno track: very fast pounding kicks, forceful clipped percussion, distortion, and intense high-energy electronic textures.", "Techno"],
    ["Industrial techno", "An industrial techno track: a pounding four-on-the-floor kick with metallic impacts, harsh noise, distorted machines, and abrasive mechanical rhythm.", "Techno"],
    ["Minimal techno", "A minimal techno track: a steady electronic kick, restrained bass, sparse repetitive percussion, and tiny gradual changes with little melody.", "Techno"],
    ["Dub techno", "A dub techno track: a steady restrained techno kick with deep chord stabs, spacious tape-like echoes, and hazy dub reverb.", "Techno"],
    ["Raw techno", "A raw techno track: an unpolished driving kick, rough analog percussion, gritty synths, and an underground repetitive groove.", "Techno"],
    ["Hardgroove techno", "A hardgroove techno track: a rolling energetic four-on-the-floor kick, looped funk percussion, syncopated drums, and a continuous rhythmic drive.", "Techno"],
    ["Dark techno", "A dark techno track: a driving steady kick, ominous low synths, tense dissonant textures, and a shadowy repetitive club groove.", "Techno"],
    ["Tribal Techno", "A tribal techno track: a relentless techno kick, dense repeating tom and hand-drum patterns, and hypnotic polyrhythmic percussion.", "Techno"],
    ["Schranz", "A schranz track: fast relentless hard techno with distorted pounding kicks, looping industrial percussion, and abrasive rave energy.", "Techno"],
    ["Progressive techno", "A progressive techno track: a steady techno pulse, spacious layering, gradual long-form arrangement changes, and restrained evolving synth motifs.", "Techno"]
  ]),
  ...genreGroup("Breaks and bass", [
    ["Breakbeat", "A breakbeat electronic club track: syncopated chopped drum breaks instead of a continuous four-on-the-floor kick, with an electronic bass groove.", undefined, ["Breaks / Breakbeat / UK Bass"]],
    ["UK garage", "A UK garage club track: swung two-step drums, skippy hi-hats, chopped vocal samples, and a deep syncopated sub-bass groove.", undefined, ["UKG"]],
    ["2-step garage", "A 2-step garage track: a swung syncopated two-step beat with missing kick hits, skippy hats, chopped vocals, and deep bass.", "UK garage"],
    ["Speed Garage", "A speed-garage track: fast swung UK garage drums, a heavy wobbling bassline, and energetic club vocal chops.", "UK garage"],
    ["Bassline", "A UK bassline track: syncopated garage drums, a prominent elastic or wobbling bass hook, and a high-energy club groove.", "UK garage"],
    ["UK bass", "A UK bass club track: broken or syncopated electronic drums, deep sub-bass, and sparse experimental UK dance production."],
    ["Dubstep", "A dubstep track: a half-time beat, deep sub-bass, syncopated snare, and modulated wobble or growling bass sound design."],
    ["UK dubstep", "A UK dubstep track: spacious half-time drums, deep restrained sub-bass, dark atmosphere, and sparse sound-system production.", "Dubstep"],
    ["Drum and bass", "A drum-and-bass track: fast breakbeat drums, syncopated snare, rolling low bass, and rapid electronic club rhythm.", undefined, ["Drum & Bass", "DnB", "D&B"]],
    ["Liquid drum and bass", "A liquid drum-and-bass track: fast breakbeats and rolling bass with smooth melodic piano, soft pads, and atmospheric soulful vocals.", "Drum and bass", ["Liquid Funk"]],
    ["Neurofunk", "A neurofunk drum-and-bass track: fast precise breaks with intricate dark modulated bass design, growls, and tense electronic details.", "Drum and bass"],
    ["Jungle", "A jungle track: rapid chopped breakbeats, especially amen-style breaks, deep reggae-influenced bass, and sampled sound-system textures."],
    ["Big beat", "A big beat track: heavy sampled breakbeats, distorted guitar or synth riffs, chunky bass, and energetic rock-influenced electronic production."],
    ["UK funky", "A UK funky club track: syncopated house-derived drums, rolling hand percussion, shuffled rhythms, and a bouncy bass groove."],
    ["Breaks", "A club breaks track: a broken syncopated drum pattern, punchy electronic kick and snare, and a bass-driven dance arrangement."],
    ["Progressive breaks", "A progressive breaks track: a broken electronic beat with long evolving synth layers, melodic builds, and spacious bass."],
    ["Nu skool breaks", "A nu-skool breaks track: tightly programmed broken beats, punchy electronic bass, sharp edits, and modern club sound design."],
    ["Future garage", "A future-garage track: shuffled half-time or two-step drums, airy vocal chops, spacious reverb, and deep atmospheric sub-bass."],
    ["Electro", "An electro dance track: syncopated electronic drum-machine rhythms, robotic bass, sharp synthetic percussion, and futuristic synths."]
  ]),
  ...genreGroup("Trance", [
    ["Trance", "A trance DJ track: a steady dance kick, sustained synthesizer pads or arpeggios, and long emotional or psychedelic builds.", undefined, ["Trance (Raw / Deep / Hypnotic)"]],
    ["Progressive trance", "A progressive trance track: a steady four-on-the-floor kick, long gradual melodic builds, atmospheric pads, and layered arpeggios.", "Trance"],
    ["Psytrance", "A psytrance track: a fast steady kick and rolling bass, psychedelic sequenced synths, rapid textures, and continuous hypnotic drive.", "Trance"],
    ["Goa trance", "A Goa-trance track: fast psychedelic arpeggios, acidic synthesizer sequences, exotic melodic motifs, and a driving dance beat.", "Psytrance"],
    ["Hard trance", "A hard-trance track: a fast forceful four-on-the-floor beat, bright sustained synth melodies, and energetic rave builds.", "Trance"],
    ["Uplifting trance", "An uplifting-trance track: a steady fast kick, bright major-key synth leads, emotional breakdowns, and soaring melodic drops.", "Trance"],
    ["Tech trance", "A tech-trance track: a driving trance kick and arpeggio combined with tougher techno percussion, darker bass, and forceful builds.", "Trance"],
    ["Vocal trance", "A vocal-trance track: a steady trance beat, sustained synth pads, and a prominent sung topline leading into melodic builds.", "Trance"],
    ["Psytech trance", "A psytech-trance track: a hypnotic techno-like kick and bass with psychedelic modulated textures and restrained trance arpeggios.", "Trance"]
  ]),
  ...genreGroup("Disco and groove", [
    ["Disco", "A disco dance recording: a four-on-the-floor beat, syncopated bass guitar, bright strings or rhythm guitar, and dance vocals.", undefined, ["Диско"]],
    ["Italo disco", "An Italo-disco track: vintage electronic drums, melodic synthesizer hooks, dramatic dance vocals, and a distinctly 1980s club sound.", "Disco", ["Italo-Disco", "Italo"]],
    ["Boogie", "A boogie track: a syncopated funk bassline, electric piano or synth chords, and an electronic disco dance groove."],
    ["Nu disco", "A nu-disco club track: modern electronic production with a disco-inspired bass groove, bright guitar or synth parts, and a steady dance beat.", "Disco", ["Nu-Disco", "Nu Disco / Disco"]],
    ["French House", "A French-house track: filtered disco or funk samples, a steady four-on-the-floor kick, compressed loops, and a warm repetitive bass groove.", "Disco"],
    ["Disco House", "A disco-house track: a four-on-the-floor house beat with prominent sampled disco strings, guitar, vocals, and funky bass.", "Disco"],
    ["Cosmic Disco", "A cosmic-disco track: a steady disco pulse, spacious synthesizers, long instrumental passages, and psychedelic or spacey textures.", "Disco"],
    ["Hi-NRG", "A Hi-NRG dance track: a fast four-on-the-floor beat, pulsing synth bass, bright arpeggios, and dramatic high-energy vocals.", "Disco"]
  ]),
  ...genreGroup("Hip-hop and R&B", [
    ["Hip-hop", "A hip-hop track: a beat-led production with sampled or programmed drums, bass, and rhythmic rap vocals.", undefined, ["Hip Hop"]],
    ["Trap", "A trap track: deep 808 sub-bass, sparse half-time drums, rapid hi-hat rolls, sharp snare, and rhythmic rap vocals.", "Hip-hop"],
    ["Grime", "A grime track: sharp syncopated electronic drums, heavy UK bass, rapid MC vocals, and a stark urban club sound."],
    ["Drill", "A drill hip-hop track: dark sliding 808 bass, sparse syncopated drums, sharp hi-hats, and rhythmic rap vocals.", "Hip-hop"],
    ["Boom bap", "A boom-bap hip-hop track: a sampled loop, punchy kick and snare, a head-nodding beat, and prominent rap vocals.", "Hip-hop"],
    ["G-house", "A G-house track: a steady four-on-the-floor house beat and bass combined with prominent hip-hop vocal samples or rap phrases."]
  ]),
  ...genreGroup("Pop and synth", [
    ["Pop", "A contemporary pop song: a memorable vocal melody, clear verse-and-chorus structure, and polished song-focused production."],
    ["Dance pop", "A dance-pop track: a strong sung hook, polished electronic production, and a steady club-ready dance beat.", "Pop"],
    ["Electropop", "An electropop song: pop vocals and songwriting over bright synthesizers, electronic drums, and polished production.", "Pop"],
    ["Synthpop", "A synth-pop song: melodic analog-style synthesizers, electronic drums, and pop vocals in a song-focused arrangement.", "Pop", ["Synth-pop"]],
    ["New wave", "A new-wave song: angular or bright synthesizers, tight drums, bass, and alternative pop or rock vocals.", "Pop"],
    ["EDM", "A mainstream EDM track: polished electronic dance production, a prominent build and drop, bright synth leads, and a strong dance kick."]
  ]),
  ...genreGroup("Rock", [
    ["Rock", "A rock recording built around electric guitar, bass, drums, and a band-led song arrangement."],
    ["Pop rock", "A pop-rock song: a clear vocal hook and song structure with electric guitar, bass, live drums, and polished rock production.", "Rock"]
  ]),
  ...genreGroup("Alternative and indie", [
    ["Indie rock", "An indie-rock band recording: electric guitars, bass guitar, live drums, and alternative vocals; not a synthesized club track."],
    ["Alternative rock", "An alternative-rock band recording: distorted electric guitars, bass, live kit drums, and rock vocals."],
    ["Post-punk", "A post-punk recording: angular guitar or synth parts, prominent bass, live drums, and dark alternative vocals."]
  ]),
  ...genreGroup("Punk and hardcore", [
    ["Punk", "A punk-rock recording: fast live drums, distorted guitar chords, raw bass, and forceful vocals."]
  ]),
  ...genreGroup("Reggae and global", [
    ["Reggae", "A reggae track: an offbeat guitar or keyboard skank, relaxed syncopated bass, and a loping drum groove."],
    ["Dub", "A dub track: a deep reggae bassline, sparse percussion, echoing effects, and spacious reverb."],
    ["Dancehall", "A dancehall track: Jamaican rhythmic production, a syncopated riddim, deep bass, and dance-oriented vocals."]
  ]),
  ...genreGroup("African", [
    ["Afrobeats", "An Afrobeats song: West African pop rhythms, syncopated percussion, melodic vocals, and a bright dance groove; not Afro house."],
    ["Amapiano", "An amapiano track: South African house-derived rhythm, laid-back four-on-the-floor or log-drum pulse, deep log-drum bass, and piano chords; not Afro house."],
    ["Afrobeat", "An Afrobeat recording: long live ensemble grooves, interlocking African percussion, horns or guitars, and socially rhythmic band arrangement; distinguish from Afrobeats pop."],
    ["Kuduro", "A kuduro dance track: fast Angolan electronic percussion, clipped syncopated rhythms, and high-energy vocals or synths."]
  ]),
  ...genreGroup("Latin and Caribbean", [
    ["Reggaeton", "A reggaeton track: a dembow rhythm, Latin percussion, heavy bass, and often Spanish-language vocals."],
    ["Baile funk", "A Brazilian baile-funk club track: syncopated tamborzão-style percussion, heavy bass, and energetic Portuguese vocal chants."]
  ]),
  ...genreGroup("Hard dance", [
    ["Hardstyle", "A hardstyle track: a fast four-on-the-floor beat with a hard distorted kick, reverse-bass or rolling bass, and rave synth leads."],
    ["Hardcore", "A hardcore rave track: extremely fast pounding kick drums, distorted low end, aggressive synths, and high-intensity electronic rhythm."],
    ["Happy hardcore", "A happy-hardcore track: very fast four-on-the-floor kick, bright euphoric synth melodies, and energetic rave vocals."],
    ["Jumpstyle", "A jumpstyle track: a fast hard dance kick, bouncing offbeat bass, repetitive synth riffs, and a rigid club pulse."],
    ["Rave", "A rave track: energetic electronic drums, bright or aggressive synthesizer stabs, and an insistent high-energy club arrangement."]
  ]),
  ...genreGroup("Classical", [
    ["Classical", "A classical orchestral recording: acoustic strings, woodwinds, brass, or piano, without drum-machine dance production."]
  ]),
  ...genreGroup("Ambient and experimental", [
    ["Ambient", "An ambient recording: slow evolving synthesizer or acoustic textures with no prominent dance kick or repetitive club beat."],
    ["Downtempo", "A downtempo electronic track: a slow relaxed beat, atmospheric textures, and restrained bass."],
    ["Leftfield", "A leftfield electronic track: unconventional rhythms, unusual sound design, and experimental structures outside standard club genres."],
    ["Chillout", "A chillout track: relaxed tempo, soft electronic or acoustic textures, gentle rhythm, and an easy listening arrangement."]
  ]),
  ...genreGroup("R&B, soul and funk", [
    ["R&B", "An R&B track: expressive sung vocals, smooth chords, syncopated drums, and deep bass in a song-focused arrangement.", undefined, ["RnB", "R and B", "R B", "РнБ"]],
    ["Soul", "A soul track: expressive vocals, warm harmony, bass, and an organic rhythm section rather than electronic club production.", undefined, ["Соул"]],
    ["Funk", "A funk track: syncopated electric bass, tight live drums, rhythmic guitar or brass stabs, and a strongly accented groove.", undefined, ["Фанк"]],
    ["Trip-hop", "A trip-hop track: a slow sampled breakbeat, deep bass, dark atmosphere, and moody vocals or textures.", "Funk"]
  ])
];

export const GENRE_ANALYSIS_TAXONOMY = Object.freeze([...GENRE_BASE_TAXONOMY]);

export const GENRE_TAXONOMY = [
  ...GENRE_BASE_TAXONOMY,
  ...genreGroup("House", [
    ["Melodic House & Techno", "", "House", ["Melodic House and Techno"]],
    ["Afro Melodic", "", "Afro house", ["Melodic Afro House", "Afro Melodic House"]],
    ["Minimal", "", "House", ["Минимал"]],
    ["Chicago House", "A Chicago house track: a four-on-the-floor drum-machine pulse, soulful sampled vocals, warm bass, piano or organ stabs, and raw club swing.", "House"],
    ["Garage House", "", "House"],
    ["French Touch", "A French-touch dance track: filtered disco or funk loops, a steady house beat, compressed repetition, and warm electronic bass.", "House"],
    ["Italo House", "", "House"],
    ["Minimal House", "", "House"],
    ["Speed House", "", "House"],
    ["Tropical House", "", "House"],
    ["Outsider House", "", "House"],
    ["Fidget House", "", "House"],
    ["Complextro", "", "Electro House"],
    ["Big Room House", "", "House"]
  ]),
  ...genreGroup("Techno", [
    ["Deep Techno", "", "Techno"],
    ["Driving Techno", "", "Techno"],
    ["Business Techno", "", "Techno"],
    ["Neo-Rave", "", "Techno"],
    ["Toytown Techno", "", "Techno"],
    ["Tekno (Free Party)", "", "Techno", ["Tekno", "Free Party Tekno"]]
  ]),
  ...genreGroup("Trance", [
    ["Classic Trance", "", "Trance"],
    ["Euro-Trance", "", "Trance"],
    ["Neo-Trance", "", "Trance"],
    ["Nitzhonot", "", "Psytrance"],
    ["Full-On", "", "Psytrance"],
    ["Darkpsy", "", "Psytrance"],
    ["Forest Psy", "", "Psytrance"],
    ["Hi-Tech Psytrance", "", "Psytrance", ["Hi-Tech"]],
    ["Progressive Psytrance", "", "Psytrance"],
    ["Suomisaundi", "", "Psytrance"],
    ["Psy-Tech", "", "Psytrance", ["Psy-Tech Trance"]]
  ]),
  ...genreGroup("Euro, 90s Club & Disco", [
    ["Eurodance", "A Eurodance track: an upbeat four-on-the-floor dance beat, bright synthesizer hooks, emphatic bass, and energetic pop vocals.", undefined, ["Euro dance", "Euro-Dance", "Евродэнс", "Евро-дэнс"]],
    ["Classic Eurodance", "", "Eurodance"],
    ["Euro-House", "", "Eurodance"],
    ["Bubblegum Dance", "", "Eurodance"],
    ["Italo Dance", "", "Eurodance"],
    ["Hands Up", "", "Eurodance"],
    ["Vocal Eurodance", "", "Eurodance"],
    ["Makina", "", "Eurodance"],
    ["Space Synth", "", undefined, ["SpaceSynth"]],
    ["Euro-Disco", ""],
    ["Post-Disco", ""]
  ]),
  ...genreGroup("Breaks and bass", [
    ["Footwork", "", "Breakbeat"],
    ["Juke", "", "Footwork"],
    ["Jersey Club", "", "Breakbeat"],
    ["Baltimore Club", "", "Breakbeat"],
    ["Ghetto House", "", "UK garage"],
    ["Ghettotech", "", "Breakbeat"],
    ["Miami Bass", "", "UK bass"],
    ["Classic UK Dubstep", "", "Dubstep", ["UK Dubstep", "Dubstep Classic"]],
    ["Brostep", "", "Dubstep"],
    ["Riddim", "", "Dubstep"],
    ["Deathstep", "", "Dubstep"],
    ["Melodic Dubstep", "", "Dubstep"],
    ["Tearout", "", "Dubstep"],
    ["Deep Dubstep", "", "Dubstep"],
    ["Trench", "", "Dubstep"],
    ["Chillstep", "", "Dubstep"],
    ["Drumstep", "", "Drum and bass"],
    ["Oldschool Jungle", "", "Jungle", ["Old School Jungle"]],
    ["Ragga Jungle", "", "Jungle"],
    ["Jump-Up", "", "Drum and bass"],
    ["Techstep", "", "Drum and bass"],
    ["Darkstep", "", "Drum and bass"],
    ["Deep DnB", "", "Drum and bass"],
    ["Dancefloor DnB", "", "Drum and bass"],
    ["Halftime DnB", "", "Drum and bass", ["Halftime"]],
    ["Drumfunk", "", "Drum and bass"],
    ["Sambass", "", "Drum and bass"],
    ["Breakcore", "", "Breaks"],
    ["IDM (Intelligent Dance Music)", "", "Breaks", ["IDM"]],
    ["Glitch", "", "Breaks"],
    ["Braindance", "", "IDM (Intelligent Dance Music)"],
    ["Deconstructed Club", "", "Breaks"]
  ]),
  ...genreGroup("Hard dance", [
    ["Gabber", "", "Hardcore"],
    ["Frenchcore", "", "Hardcore"],
    ["Terrorcore", "", "Hardcore"],
    ["Speedcore", "", "Hardcore"],
    ["Splittercore", "", "Speedcore"],
    ["Extratone", "", "Speedcore"],
    ["Uptempo Hardcore", "", "Hardcore", ["Uptempo"]],
    ["Mainstyle", "", "Hardstyle"],
    ["UK Hardcore", "", "Hardcore"],
    ["Euphoric Hardstyle", "", "Hardstyle"],
    ["Rawstyle", "", "Hardstyle"],
    ["Xtra Raw", "", "Rawstyle"],
    ["Hardbass", "", "Hardstyle"]
  ]),
  ...genreGroup("Hyperpop and webcore", [
    ["Hyperpop", ""],
    ["Digicore", "", "Hyperpop"],
    ["Glitchcore", "", "Hyperpop"],
    ["Scenecore", "", "Hyperpop"],
    ["Nightcore", ""],
    ["Daycore", ""],
    ["Dariacore", "", "Hyperpop"],
    ["HexD", "", "Hyperpop"],
    ["Krushclub", "", "Hyperpop"],
    ["Sigilkore", "", "Hyperpop"],
    ["Weirdcore", ""]
  ]),
  ...genreGroup("Vaporwave and aesthetic", [
    ["Vaporwave", ""],
    ["Mallsoft", "", "Vaporwave"],
    ["Future Funk", "", "Vaporwave"],
    ["Barber Beats", "", "Vaporwave"],
    ["Vapor-Trap", "", "Vaporwave"],
    ["Hardvapour", "", "Vaporwave"],
    ["Slushwave", "", "Vaporwave"],
    ["Signalwave", "", "Vaporwave"],
    ["Simpsonwave", "", "Vaporwave"]
  ]),
  ...genreGroup("Synthwave and chiptune", [
    ["Synthwave", ""],
    ["Retrowave", "", "Synthwave"],
    ["Darksynth", "", "Synthwave"],
    ["Outrun", "", "Synthwave"],
    ["Chillwave", "", "Synthwave"],
    ["Dreamwave", "", "Synthwave"],
    ["Cyberpunk", "", "Synthwave"],
    ["Chiptune", ""],
    ["Nintendocore", "", "Chiptune"],
    ["Bitpop", "", "Chiptune"],
    ["Tracker Music", "", "Chiptune"],
    ["Keygen Music", "", "Chiptune"]
  ]),
  ...genreGroup("Ambient and experimental", [
    ["Space Ambient", "", "Ambient"],
    ["Dark Ambient", "", "Ambient"],
    ["Drone", "", "Ambient"],
    ["Psybient / Psychill", "", "Ambient", ["Psybient", "Psychill"]],
    ["Illbient", "", "Ambient"],
    ["Lowercase", "", "Ambient"],
    ["Noise", ""],
    ["Harsh Noise", "", "Noise"],
    ["Japanoise", "", "Noise"],
    ["Power Electronics", "", "Noise"],
    ["Death Industrial", "", "Noise"],
    ["Musique Concrète", "", "Ambient", ["Musique Concrete"]],
    ["Electroacoustic", "", "Ambient"],
    ["Plunderphonics", "", "Ambient"],
    ["Field Recording", "", "Ambient"]
  ]),
  ...genreGroup("Hip-hop and R&B", [
    ["Old School Hip-Hop", "", "Hip-hop", ["Old School"]],
    ["Gangsta Rap", "", "Hip-hop"],
    ["G-Funk", "", "Hip-hop"],
    ["East Coast Hip-Hop", "", "Hip-hop", ["East Coast"]],
    ["West Coast Hip-Hop", "", "Hip-hop", ["West Coast"]],
    ["Southern Hip-Hop", "", "Hip-hop"],
    ["Chopped and Screwed", "", "Hip-hop"],
    ["Crunk", "", "Hip-hop"],
    ["Bounce", "", "Hip-hop"],
    ["Memphis Rap", "", "Hip-hop"],
    ["Latin Trap", "", "Trap"],
    ["UK Drill", "", "Drill"],
    ["Chicago Drill", "", "Drill"],
    ["Brooklyn Drill", "", "Drill"],
    ["Bronx Drill", "", "Drill"],
    ["Australian Drill", "", "Drill", ["AUS Drill"]],
    ["Cloud Rap", "", "Hip-hop"],
    ["Emo Rap", "", "Hip-hop"],
    ["Mumble Rap", "", "Hip-hop"],
    ["Conscious Rap", "", "Hip-hop", ["Conscious", "Conscious Hip-Hop"]],
    ["Jazz Rap", "", "Hip-hop"],
    ["Abstract Hip-Hop", "", "Hip-hop"],
    ["Experimental Hip-Hop", "", "Hip-hop"],
    ["Horrorcore", "", "Hip-hop"],
    ["Plugg", "", "Hip-hop"],
    ["Pluggnb", "", "Plugg"],
    ["Tread", "", "Hip-hop"]
  ]),
  ...genreGroup("Phonk", [
    ["Phonk", ""],
    ["Drift Phonk", "", "Phonk"],
    ["Brazilian Phonk", "", "Phonk"],
    ["Phonk House", "", "Phonk"],
    ["Wave Phonk", "", "Phonk"],
    ["Chill Phonk", "", "Phonk"],
    ["Rare Phonk", "", "Phonk"],
    ["Hard Phonk", "", "Phonk"],
    ["Aggressive Phonk", "", "Phonk"]
  ]),
  ...genreGroup("R&B, soul and funk", [
    ["Contemporary R&B", "", "R&B"],
    ["Alternative R&B", "", "R&B"],
    ["Neo-Soul", "", "Soul"],
    ["Motown", "", "Soul"],
    ["Northern Soul", "", "Soul"],
    ["Doo-Wop", "", "Soul"],
    ["Quiet Storm", "", "R&B"],
    ["Blue-Eyed Soul", "", "Soul"],
    ["Gospel", "", "Soul"],
    ["P-Funk", "", "Funk"],
    ["Deep Funk", "", "Funk"],
    ["Afro-Funk", "", "Funk"],
    ["Go-Go", "", "Funk"],
    ["New Jack Swing", "", "R&B"]
  ]),
  ...genreGroup("Rock", [
    ["Rock and Roll", "", "Rock"],
    ["Rockabilly", "", "Rock and Roll"],
    ["Psychobilly", "", "Rockabilly"],
    ["Blues Rock", "", "Rock"],
    ["Garage Rock", "", "Rock"],
    ["Psychedelic Rock", "", "Rock"],
    ["Hard Rock", "", "Rock"],
    ["Glam Rock", "", "Rock"],
    ["Surf Rock", "", "Rock"],
    ["Pub Rock", "", "Rock"],
    ["Southern Rock", "", "Rock"],
    ["Soft Rock", "", "Rock"],
    ["Yacht Rock", "", "Soft Rock"],
    ["Progressive Rock", "", "Rock"],
    ["Math Rock", "", "Progressive Rock"],
    ["Krautrock", "", "Progressive Rock"],
    ["Space Rock", "", "Progressive Rock"],
    ["Post-Rock", "", "Rock"],
    ["Instrumental Rock", "", "Rock"],
    ["Art Rock", "", "Rock"],
    ["Symphonic Rock", "", "Progressive Rock"],
    ["Neo-Prog", "", "Progressive Rock"]
  ]),
  ...genreGroup("Alternative and indie", [
    ["Grunge", "", "Alternative rock"],
    ["Shoegaze", "", "Indie rock"],
    ["Dream Pop", "", "Indie rock"],
    ["Britpop", "", "Indie rock"],
    ["Noise Rock", "", "Alternative rock"],
    ["Post-Punk Revival", "", "Post-punk"],
    ["Gothic Rock", "", "Alternative rock"],
    ["Darkwave", "", "Post-punk"],
    ["Coldwave", "", "Post-punk"],
    ["Ethereal Wave", "", "Post-punk"],
    ["No Wave", "", "Post-punk"],
    ["Indie Folk", "", "Indie rock"],
    ["Twee Pop", "", "Indie rock"],
    ["Sadcore", "", "Indie rock"],
    ["Slowcore", "", "Indie rock"],
    ["J-Rock", "", "Indie rock"],
    ["Visual Kei", "", "J-Rock"]
  ]),
  ...genreGroup("Punk and hardcore", [
    ["Ramonescore", "", "Punk"],
    ["Pop-Punk", "", "Punk"],
    ["Skate Punk", "", "Punk"],
    ["Street Punk", "", "Punk"],
    ["Oi!", "", "Punk"],
    ["Anarcho-Punk", "", "Punk"],
    ["Crust Punk", "", "Punk"],
    ["D-Beat", "", "Punk"],
    ["Hardcore Punk", "", "Punk"],
    ["Post-Hardcore", "", "Hardcore Punk"],
    ["Screamo (Skramz)", "", "Post-Hardcore", ["Screamo", "Skramz"]],
    ["Midwest Emo", "", "Post-Hardcore"],
    ["Emoviolence", "", "Post-Hardcore"],
    ["Grindcore", "", "Hardcore Punk"],
    ["Goregrind", "", "Grindcore"],
    ["Pornogrind", "", "Grindcore"],
    ["Powerviolence", "", "Hardcore Punk"]
  ]),
  ...genreGroup("Metal", [
    ["Metal", "A metal recording driven by amplified guitars, forceful drums, and heavy distorted riffs."],
    ["Heavy Metal", "", "Metal"],
    ["Speed Metal", "", "Heavy Metal"],
    ["Power Metal", "", "Heavy Metal"],
    ["US Power Metal", "", "Power Metal", ["USPM"]],
    ["European Power Metal", "", "Power Metal", ["EUPM"]],
    ["Symphonic Metal", "", "Heavy Metal"],
    ["Neo-Classical Metal", "", "Heavy Metal"],
    ["Thrash Metal", "", "Heavy Metal"],
    ["Crossover Thrash", "", "Thrash Metal", ["Crossover"]],
    ["Death Metal", "", "Metal"],
    ["Old School Death Metal", "", "Death Metal", ["OSDM"]],
    ["Brutal Death Metal", "", "Death Metal"],
    ["Technical Death Metal", "", "Death Metal"],
    ["Melodic Death Metal", "", "Death Metal"],
    ["Slam Death Metal", "", "Death Metal"],
    ["Black Metal", "", "Metal"],
    ["First Wave Black Metal", "", "Black Metal"],
    ["Second Wave Black Metal", "", "Black Metal"],
    ["Atmospheric Black Metal", "", "Black Metal"],
    ["DSBM", "", "Black Metal", ["Depressive Suicidal Black Metal"]],
    ["Symphonic Black Metal", "", "Black Metal"],
    ["Raw Black Metal", "", "Black Metal"],
    ["War Metal", "", "Black Metal"],
    ["Post-Black Metal", "", "Black Metal"],
    ["Blackgaze", "", "Black Metal"],
    ["Doom Metal", "", "Metal"],
    ["Traditional Doom Metal", "", "Doom Metal"],
    ["Epic Doom Metal", "", "Doom Metal"],
    ["Funeral Doom", "", "Doom Metal"],
    ["Death/Doom", "", "Doom Metal"],
    ["Stoner Doom", "", "Doom Metal"],
    ["Sludge Metal", "", "Doom Metal"],
    ["Drone Doom Metal", "", "Doom Metal"],
    ["Nu Metal", "", "Metal"],
    ["Groove Metal", "", "Metal"],
    ["Industrial Metal", "", "Metal"],
    ["Metalcore", "", "Metal"],
    ["Melodic Metalcore", "", "Metalcore"],
    ["Mathcore", "", "Metalcore"],
    ["Electronicore", "", "Metalcore"],
    ["Deathcore", "", "Metal"],
    ["Djent", "", "Metal"],
    ["Folk Metal", "", "Metal"],
    ["Viking Metal", "", "Folk Metal"],
    ["Pirate Metal", "", "Folk Metal"],
    ["Kawaii Metal", "", "Metal"]
  ])
];

GENRE_TAXONOMY.push(
  ...genreGroup("African", [
    ["Highlife", "", "Afrobeat"],
    ["Hiplife", "", "Afrobeats"],
    ["Coupé-Décalé", "", "Afrobeats", ["Coupe-Decale"]],
    ["Kizomba", "", "Afrobeats"],
    ["Soukous", "", "Afrobeat"],
    ["Mbalax", "", "Afrobeat"],
    ["Gqom", "", "Amapiano"],
    ["Singeli", "", "Amapiano"],
    ["Bongo Flava", "", "Afrobeats"],
    ["Kwaito", "", "Amapiano"],
    ["Mbaqanga", "", "Afrobeat"]
  ]),
  ...genreGroup("Latin and Caribbean", [
    ["Latin music", "A Latin music recording with regional Latin American or Caribbean rhythm, instrumentation, and arrangement.", undefined, ["Latin"]],
    ["Classic Reggaeton", "", "Reggaeton"],
    ["Neoperreo", "", "Reggaeton"],
    ["Dembow", "", "Reggaeton"],
    ["Caribbean music", "A Caribbean music recording shaped by Caribbean rhythm, instrumentation, and dance traditions."],
    ["Ska", "", "Caribbean music"],
    ["Rocksteady", "", "Caribbean music"],
    ["Soca", "", "Caribbean music"],
    ["Calypso", "", "Caribbean music"],
    ["Mento", "", "Caribbean music"],
    ["Bossa Nova", "", "Latin music"],
    ["Samba", "", "Latin music"],
    ["Pagode", "", "Samba"],
    ["Tropicália", "", "Latin music", ["Tropicalia"]],
    ["Tango", "", "Latin music"],
    ["Cumbia", "", "Latin music"],
    ["Vallenato", "", "Cumbia"],
    ["Bachata", "", "Latin music"],
    ["Merengue", "", "Latin music"],
    ["Salsa", "", "Latin music"],
    ["Mariachi", "", "Latin music"],
    ["Ranchera", "", "Latin music"],
    ["Norteño", "", "Latin music", ["Norteno"]],
    ["Corridos Tumbados", "", "Latin music"]
  ]),
  ...genreGroup("Asian and Middle Eastern", [
    ["Asian music", "A traditional or contemporary Asian music recording with regional instruments, scales, rhythm, and performance conventions."],
    ["Dangdut", "", "Asian music"],
    ["Gamelan", "", "Asian music"],
    ["Carnatic", "", "Asian music"],
    ["Hindustani", "", "Asian music"],
    ["Bhangra", "", "Asian music"],
    ["Qawwali", "", "Asian music"],
    ["Ghazal", "", "Asian music"],
    ["Enka", "", "Asian music"],
    ["Trot", "", "Asian music"],
    ["Middle Eastern music", "A Middle Eastern music recording with regional melodic modes, rhythm, instrumentation, and vocal style."],
    ["Raï", "", "Middle Eastern music", ["Rai"]],
    ["Dabke", "", "Middle Eastern music"],
    ["Chalga", "", "Middle Eastern music"],
    ["Turbo-Folk", "", "Middle Eastern music"]
  ]),
  ...genreGroup("Pop and synth", [
    ["Teen Pop", "", "Pop"],
    ["Bubblegum Pop", "", "Pop"],
    ["Brill Building Pop", "", "Pop", ["Brill Building"]],
    ["K-Pop", "", "Pop"],
    ["J-Pop", "", "Pop"],
    ["City Pop", "", "Pop"],
    ["Shibuya-kei", "", "Pop"],
    ["Mandopop", "", "Pop"],
    ["V-Pop", "", "Pop"],
    ["T-Pop", "", "Pop"],
    ["Latin Pop", "", "Pop"],
    ["Afropop", "", "Pop"],
    ["Art Pop", "", "Pop"],
    ["Sophisti-Pop", "", "Pop"],
    ["Avant-Pop", "", "Pop"],
    ["Bedroom Pop", "", "Pop"]
  ]),
  ...genreGroup("Jazz", [
    ["Jazz", "A jazz recording featuring improvisation, jazz harmony, and a jazz rhythm-section or ensemble arrangement."],
    ["Ragtime", "", "Jazz"],
    ["Dixieland", "", "Jazz"],
    ["Swing", "", "Jazz"],
    ["Bebop", "", "Jazz"],
    ["Hard Bop", "", "Jazz"],
    ["Cool Jazz", "", "Jazz"],
    ["Modal Jazz", "", "Jazz"],
    ["Free Jazz", "", "Jazz"],
    ["Avant-Garde Jazz", "", "Jazz"],
    ["Jazz Fusion", "", "Jazz"],
    ["Acid Jazz", "", "Jazz"],
    ["Smooth Jazz", "", "Jazz"],
    ["Nu Jazz", "", "Jazz"],
    ["Gypsy Jazz", "", "Jazz"],
    ["Dark Jazz", "", "Jazz"]
  ]),
  ...genreGroup("Blues and folk", [
    ["Blues", "A blues recording with blues harmony, expressive phrasing, and blues-derived guitar, vocal, or ensemble style."],
    ["Delta Blues", "", "Blues"],
    ["Chicago Blues", "", "Blues"],
    ["Texas Blues", "", "Blues"],
    ["Piedmont Blues", "", "Blues"],
    ["Rhythm and Blues", "", "Blues", ["R&B"]],
    ["Zydeco", "", "Blues"],
    ["Cajun", "", "Blues"],
    ["Folk", "A folk recording centered on traditional or singer-songwriter performance, acoustic instruments, and folk song forms."],
    ["Celtic Folk", "", "Folk"],
    ["Bluegrass", "", "Folk"],
    ["Americana", "", "Folk"],
    ["Country", "", "Folk"],
    ["Honky Tonk", "", "Country"],
    ["Outlaw Country", "", "Country"],
    ["Bakersfield Sound", "", "Country"],
    ["Bro-Country", "", "Country"],
    ["Contemporary Country", "", "Country"],
    ["Klezmer", "", "Folk"],
    ["Flamenco", "", "Folk"],
    ["Fado", "", "Folk"],
    ["Polka", "", "Folk"],
    ["Sea Shanties", "", "Folk"]
  ]),
  ...genreGroup("Classical", [
    ["Medieval", "", "Classical"],
    ["Renaissance", "", "Classical"],
    ["Baroque", "", "Classical"],
    ["Romantic", "", "Classical"],
    ["Impressionist", "", "Classical"],
    ["Expressionist", "", "Classical"],
    ["Neoclassical", "", "Classical"],
    ["Serialism", "", "Classical"],
    ["Minimalism", "", "Classical"],
    ["Post-Minimalism", "", "Classical"],
    ["Microtonal", "", "Classical"]
  ]),
  ...genreGroup("Latin and Caribbean", [
    ["Afro Latin", "An Afro-Latin dance track: Afro and Latin percussion (congas, timbales, hand drums) over a steady club groove, often with Spanish or Portuguese vocal phrases; between Afro house and Latin house.", "Latin music", ["Afro-Latin", "Afro Latino", "Afro Latin House", "Latin Afro"]],
    ["Latin Electronic", "", "Latin music", ["Latin Dance", "Electro Latino"]],
    ["Latin Urban", "", "Latin music", ["Urbano Latino", "Urbano"]],
    ["Perreo", "", "Reggaeton"],
    ["Moombahton", "", "Reggaeton"],
    ["Moombahcore", "", "Moombahton"],
    ["Zouk", "", "Caribbean music"],
    ["Kompa", "", "Caribbean music"],
    ["Roots Reggae", "", "Reggae"],
    ["Lovers Rock", "", "Reggae"],
    ["Reggae Fusion", "", "Reggae"],
    ["Funk Melody", "", "Baile funk"],
    ["Brazilian Bass", "", "Bass House"],
    ["Latin Jazz", "", "Jazz"]
  ]),
  ...genreGroup("African", [
    ["Afro Soul", "", "Afrobeats"],
    ["Afro Fusion", "", "Afrobeats"],
    ["3-Step", "", "Amapiano", ["3 Step", "3 Step Afro House", "3-Step Afro House", "Three Step"]]
  ]),
  ...genreGroup("Electronic", [
    ["Electronica", "An electronica track: melodic or textural electronic music with programmed beats, synth layers, and a non-club, listening-oriented arrangement.", undefined, ["Electronic", "Electronic Music"]],
    ["Electroclash", "", "Electro"],
    ["Dark Electro", "", "Electro"],
    ["EBM", "", "Industrial", ["Electronic Body Music"]],
    ["Industrial", ""],
    ["Chill House", "", "House", ["Chillhouse"]],
    ["Lounge", "", "Chillout"],
    ["Balearic", "", "Disco"],
    ["Future Bass", "", "EDM", ["Trap / Future Bass", "Future Bass / Trap"]],
    ["Melodic Bass", "", "Future Bass"],
    ["Trap EDM", "", "EDM"],
    ["Mainstage", "", "EDM", ["Main Stage", "Big Room"]],
    ["Eurobeat", "", "Euro-Disco"],
    ["Dream Trance", "", "Trance"]
  ]),
  ...genreGroup("Score, stage and sacred", [
    ["Cinematic / Film Score", "", undefined, ["Cinematic", "Film Score", "Soundtrack"]],
    ["Video Game Music", "", "Cinematic / Film Score", ["VGM", "Game Music"]],
    ["Production Music", "", "Cinematic / Film Score", ["Library Music"]],
    ["Musicals", "", undefined, ["Musical Theatre"]],
    ["Cabaret", "", "Musicals"],
    ["Vaudeville", "", "Musicals"],
    ["Sacred Music", ""],
    ["Gregorian Chant", "", "Sacred Music"],
    ["Qasida", "", "Sacred Music"],
    ["Bhajan", "", "Sacred Music"]
  ]),
  ...genreGroup("Pop", [
    ["Funk-Pop", "", "Pop", ["Funk Pop", "Funkpop", "Pop Funk", "Pop-Funk", "Фанк-поп"]],
    ["Disco Pop", "", "Pop", ["Disco-Pop", "Discopop", "Pop Disco", "Диско-поп"]],
    ["Pop Soul", "", "Pop", ["Soul Pop", "Soul-Pop"]],
    ["Pop R&B", "", "Pop", ["R&B Pop", "RNB Pop"]],
    ["Indie Pop", "", "Pop"],
    ["Power Pop", "", "Pop"],
    ["Chamber Pop", "", "Pop"],
    ["Baroque Pop", "", "Pop"],
    ["Sunshine Pop", "", "Pop"],
    ["Orchestral Pop", "", "Pop"],
    ["Country Pop", "", "Pop"],
    ["Folk Pop", "", "Pop"],
    ["Dance-Rock", "", "Pop"],
    ["Europop", "", "Pop"],
    ["Tropical Pop", "", "Pop"],
    ["Acoustic Pop", "", "Pop"],
    ["Pop Reggae", "", "Pop"],
    ["Pop Ballad", "", "Pop"],
    ["Soft Pop", "", "Pop"],
    ["Alternative Pop", "", "Pop"],
    ["Retro Pop", "", "Pop"],
    ["Dancehall Pop", "", "Pop", ["Pop Dancehall"]]
  ]),
  ...genreGroup("R&B, soul and funk", [
    ["Classic R&B", "", "R&B"],
    ["Smooth R&B", "", "R&B"],
    ["Trap Soul", "", "R&B"],
    ["Hip-Hop Soul", "", "R&B"],
    ["R&B/Soul", "", "R&B"],
    ["Funk R&B", "", "R&B"],
    ["Electro R&B", "", "R&B"],
    ["Latin R&B", "", "R&B"],
    ["Indie R&B", "", "R&B"],
    ["Soulful R&B", "", "R&B"],
    ["Funk Soul", "", "Funk", ["Soul Funk", "Funk / Soul"]],
    ["Electro Funk", "", "Funk"],
    ["Synth Funk", "", "Funk"],
    ["Jazz Funk", "", "Funk"],
    ["Funk Rock", "", "Funk"],
    ["Funk Metal", "", "Funk"],
    ["Minneapolis Sound", "", "Funk"],
    ["West Coast Funk", "", "Funk"],
    ["Britfunk", "", "Funk"],
    ["Psychedelic Funk", "", "Funk"],
    ["Modern Funk", "", "Funk"],
    ["Rare Groove", "", "Funk"],
    ["Southern Soul", "", "Soul"],
    ["Deep Soul", "", "Soul"],
    ["Memphis Soul", "", "Soul"],
    ["Philadelphia Soul", "", "Soul"],
    ["Chicago Soul", "", "Soul"],
    ["Psychedelic Soul", "", "Soul"],
    ["Smooth Soul", "", "Soul"],
    ["Modern Soul", "", "Soul"],
    ["Soul Jazz", "", "Soul"],
    ["Gospel Soul", "", "Soul"],
    ["Brown-Eyed Soul", "", "Soul"],
    ["Southern Gospel", "", "Soul"]
  ]),
  ...genreGroup("Disco and groove", [
    ["Disco Funk", "", "Disco", ["Funk Disco", "Disco-Funk"]],
    ["Classic Disco", "", "Disco"],
    ["Soulful Disco", "", "Disco"],
    ["Disco Soul", "", "Disco"],
    ["Space Disco", "", "Disco"],
    ["Electronic Disco", "", "Disco"],
    ["Latin Disco", "", "Disco"],
    ["Afro Disco", "", "Disco"],
    ["Brazilian Disco", "", "Disco"],
    ["New York Disco", "", "Disco"],
    ["Indian Disco", "", "Disco"],
    ["Japanese Disco", "", "Disco"],
    ["Disco Rap", "", "Disco"],
    ["Disco Rock", "", "Disco"],
    ["Orchestral Disco", "", "Disco"]
  ]),
  ...genreGroup("Hip-hop and R&B", [
    ["Pop Rap", "", "Hip-hop", ["Pop Hip-Hop"]],
    ["Hip-House", "", "Hip-hop"],
    ["Latin Hip-Hop", "", "Hip-hop"],
    ["Alternative Hip-Hop", "", "Hip-hop"],
    ["Hardcore Hip-Hop", "", "Hip-hop"],
    ["Instrumental Hip-Hop", "", "Hip-hop"],
    ["Melodic Rap", "", "Hip-hop"],
    ["Rap Rock", "", "Hip-hop"],
    ["Ragga HipHop", "", "Hip-hop"],
    ["Jazz Hop", "", "Hip-hop"],
    ["Party Rap", "", "Hip-hop"],
    ["Dirty South", "", "Hip-hop"],
    ["Chicano Rap", "", "Hip-hop"],
    ["UK Rap", "", "Hip-hop"],
    ["French Rap", "", "Hip-hop"],
    ["Russian Rap", "", "Hip-hop"],
    ["Arab Hip-Hop", "", "Hip-hop"],
    ["Desi Hip-Hop", "", "Hip-hop"]
  ]),
  ...genreGroup("Latin and Caribbean", [
    ["Reggaeton Pop", "", "Reggaeton"],
    ["Reggaeton Romántico", "", "Reggaeton"],
    ["Reggaeton Fusion", "", "Reggaeton"],
    ["Reggaeton Mexicano", "", "Reggaeton"],
    ["Moombahsoul", "", "Moombahton"],
    ["Moombahpop", "", "Moombahton"],
    ["Salsa Romántica", "", "Latin music"],
    ["Salsa Dura", "", "Latin music"],
    ["Merengue Urbano", "", "Latin music"],
    ["Latin Funk", "", "Latin music"],
    ["Bachata Urbana", "", "Latin music"],
    ["Cumbia Pop", "", "Latin music"],
    ["Cubaton", "", "Latin music"],
    ["Guaracha", "", "Latin music"],
    ["Plena", "", "Latin music"],
    ["Bomba", "", "Latin music"],
    ["Samba Rock", "", "Latin music"],
    ["Samba Funk", "", "Latin music"]
  ]),
  ...genreGroup("House", [
    ["Deep Funky House", "", "House"],
    ["Funky Tech House", "", "House"],
    ["Soulful Deep House", "", "House"],
    ["Jazz House", "", "House", ["Jazzy House"]],
    ["Soulful Afro House", "", "House"],
    ["Disco Tech", "", "House"],
    ["Latin Tech House", "", "Tech house", ["Latin Tech"]],
    ["Afro Tribal", "", "House"],
    ["Organic Deep House", "", "House"],
    ["Deep Tech House", "", "House"]
  ])
);

export const GENRE_BY_NAME = new Map(GENRE_TAXONOMY.map((genre) => [genre.name.trim().toLowerCase(), genre]));

// Names, aliases and spelling variants ("3 Step" = "3-Step", "Electronic" = Electronica) all resolve to the same genre.
let genreByLooseName = null;

function findGenreLoosely(name) {
  if (!genreByLooseName) {
    genreByLooseName = new Map();
    for (const genre of GENRE_TAXONOMY) {
      for (const label of [genre.name, ...(genre.aliases ?? [])]) {
        const key = normalizeGenreSearch(label);
        if (key && !genreByLooseName.has(key)) genreByLooseName.set(key, genre);
      }
    }
  }
  return genreByLooseName.get(normalizeGenreSearch(name));
}

// The app's own spelling of a genre: the name from its genre list, written the same way everywhere (each word capitalised, small
// linking words and ready-made acronyms left alone): "3 Step" -> "3-Step", "Electronic" -> "Electronica", "Tech house" and "tech House" -> "Tech House".
const LINKING_WORDS = new Set(["and", "of", "the", "in", "on", "for", "a", "to", "de", "la", "y", "n"]);

function capitaliseGenreName(name) {
  return name.split(" ").map((word, index) => word.split("-").map((part, partIndex) => {
    if (!part || /[A-Z]/.test(part.slice(1)) || /^\d/.test(part)) return part; // acronyms and "3-Step" style names stay as they are
    if ((index > 0 || partIndex > 0) && LINKING_WORDS.has(part.toLowerCase())) return part.toLowerCase();
    return part[0].toUpperCase() + part.slice(1);
  }).join("-")).join(" ");
}

export function canonicalGenreName(name) {
  const text = String(name ?? "").trim();
  if (!text) return text;
  const found = GENRE_BY_NAME.get(text.toLowerCase()) ?? findGenreLoosely(text);
  return found ? capitaliseGenreName(found.name) : text;
}

export function genreTagSuggestions(customNames = []) {
  const names = [...GENRE_TAXONOMY.map(genre => genre.name), ...customNames];
  return [...new Set(names.map(canonicalGenreName).filter(Boolean))].sort();
}

export function getGenreFamily(name) {
  const exact = GENRE_BY_NAME.get(String(name ?? "").trim().toLowerCase());
  return (exact ?? findGenreLoosely(name))?.family ?? "Other";
}

export function normalizeGenreSearch(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function searchGenres(query) {
  const normalizedQuery = normalizeGenreSearch(query);
  if (!normalizedQuery) return [];
  const results = GENRE_TAXONOMY.filter((genre) => {
    const parents = [];
    let parentName = genre.parent;
    while (parentName) {
      parents.push(parentName);
      parentName = GENRE_BY_NAME.get(parentName.trim().toLowerCase())?.parent;
    }
    return [genre.name, ...(genre.aliases ?? []), ...parents]
      .some((value) => normalizeGenreSearch(value).includes(normalizedQuery));
  });
  const exact = GENRE_BY_NAME.get(String(query).trim().toLowerCase()) ?? findGenreLoosely(query);
  return exact ? [exact, ...results.filter(genre => genre !== exact)] : results;
}

export function getGenreSearchPath(genre) {
  const path = [];
  let parentName = genre?.parent;
  while (parentName) {
    const parent = GENRE_BY_NAME.get(parentName.trim().toLowerCase());
    const label = parent?.name || parentName;
    if (path[0]?.toLowerCase() !== label.toLowerCase()) path.unshift(label);
    parentName = parent?.parent;
  }
  const family = genre?.family;
  if (family && family.toLowerCase() !== String(genre?.name ?? "").toLowerCase()
    && path[0]?.toLowerCase() !== family.toLowerCase()) path.unshift(family);
  return path.join(" / ");
}


// Colour per genre. A genre that has subgenres owns a colour and they share it (Afro house = Afro Tech);
// a subgenre without children of its own takes its parent's colour; unrelated genres get distinct hues.
const PARENT_NAMES = new Set(GENRE_TAXONOMY.map((genre) => genre.parent?.trim().toLowerCase()).filter(Boolean));

function genreColorGroup(name) {
  let current = String(name ?? "").trim().toLowerCase();
  for (let depth = 0; depth < 8; depth += 1) {
    const genre = GENRE_BY_NAME.get(current);
    const parent = genre?.parent?.trim().toLowerCase();
    if (!genre || !parent || PARENT_NAMES.has(current) || !GENRE_BY_NAME.has(parent)) return current;
    current = parent;
  }
  return current;
}

const COLOR_GROUP_INDEX = new Map();
for (const genre of GENRE_TAXONOMY) {
  const group = genreColorGroup(genre.name);
  if (!COLOR_GROUP_INDEX.has(group)) COLOR_GROUP_INDEX.set(group, COLOR_GROUP_INDEX.size);
}

export function genreColor(name) {
  const group = genreColorGroup(name);
  if (!group) return "";
  let index = COLOR_GROUP_INDEX.get(group);
  if (index === undefined) index = Array.from(group).reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7); // not in the taxonomy: stable colour from the name
  const lightness = [66, 58, 73][index % 3];
  return "hsl(" + Math.round((index * 137.508) % 360) + " 72% " + lightness + "%)";
}
