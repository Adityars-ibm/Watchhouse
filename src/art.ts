// Integer coordinates keep the sprites and furniture crisp at any display density.
type Ink = (x: number, y: number, w: number, h: number, color: string) => void
function pen(c: HTMLCanvasElement, w: number, h: number): Ink {
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  return (x, y, a, b, color) => {
    ctx.fillStyle = color
    ctx.fillRect(Math.floor(x), Math.floor(y), a, b)
  }
}
export function beaver(c: HTMLCanvasElement) {
  const r = pen(c, 22, 22)
  const palette: Record<string, string> = {
    x: '#4b281f',
    o: '#e78135',
    y: '#ffb849',
    a: '#ffcf78',
    b: '#211820',
    w: '#fff3d7',
    s: '#a65028',
  }
  ;[
    '  xxxx          xxxx',
    ' xoyyoxxxxxxxxxxoyyox',
    ' xyssoyyyyyyyyyyossyx',
    ' xysoyyyyyyyyyyyyosyx',
    ' xoyyyyyyyyyyyyyyyyox',
    '  xyyyyyyyyyyyyyyyyx',
    ' xoyyyayyyyyyyayyyyox',
    ' xyyybbbyyyyyybbbyyyx',
    ' xyyywbbyyyyyywbbyyyx',
    ' xoyybbbyyyyyybbbyyox',
    ' xooyyaaabbbbaaayysox',
    ' xssoaaaabbbbaaaaossx',
    ' xsoaaaaaabbaaaaaaosx',
    ' xsoaaabbabbabbaaaosx',
    '  xsoaaaabbbbaaaaosx',
    '   xsooaawwawwaoosx',
    '    xssoswwswwossx',
    '      xxxwwxwwxx',
    '         xxxxxx',
  ].forEach((row, y) =>
    [...row].forEach((p, x) => {
      if (palette[p]) r(x, y + 2, 1, 1, palette[p])
    }),
  )
}
const skins = [
  '#ffcf97',
  '#f2ae77',
  '#edaa81',
  '#b97050',
  '#ffce9d',
  '#edab7e',
  '#ffce9d',
  '#9d5b46',
  '#ffc48d',
  '#da8964',
  '#f2b185',
]
const hairs = [
  '#613632',
  '#7e50b8',
  '#b64b27',
  '#362843',
  '#243555',
  '#b84959',
  '#3d659d',
  '#282437',
  '#9b5844',
  '#453047',
  '#72442e',
]
const shirts = [
  '#e38c38',
  '#aa7ef1',
  '#65b7e2',
  '#558bdb',
  '#48bdba',
  '#f0799c',
  '#9e75e5',
  '#46ba8b',
  '#8aaebe',
  '#dd8455',
  '#71bb70',
]
export function character(c: HTMLCanvasElement, look: number) {
  const r = pen(c, 24, 28),
    i = look % 11,
    h = hairs[i],
    s = skins[i],
    t = shirts[i],
    o = '#201b2b',
    l = '#fff7d9'
  const cap = i === 2 || i === 5 || i === 8,
    long = i === 1 || i === 6 || i === 9
  r(3, 25, 18, 2, '#150f244f')
  r(5, 23, 14, 5, '#17162860')
  r(5, 16, 14, 10, o)
  r(3, 18, 18, 6, o)
  r(5, 25, 6, 2, o)
  r(13, 25, 6, 2, o)
  r(6, 22, 12, 3, '#384364')
  r(11, 23, 2, 3, o)
  r(6, 25, 4, 1, '#7d7e95')
  r(14, 25, 4, 1, '#7d7e95')
  r(5, 17, 14, 5, t)
  r(4, 19, 16, 2, t)
  r(4, 21, 3, 2, s)
  r(17, 21, 3, 2, s)
  r(7, 20, 1, 2, '#18163655')
  r(16, 20, 1, 2, '#18163655')
  r(10, 17, 4, 2, l)
  r(11, 19, 2, 2, i === 0 ? '#b5333b' : '#ffffff70')
  r(4, 4, 16, 12, o)
  r(6, 2, 12, 15, o)
  r(3, 6, 18, 8, o)
  r(8, 1, 8, 2, o)
  r(5, 5, 14, 10, h)
  r(7, 3, 10, 4, h)
  r(4, 7, 16, 5, h)
  if (long) {
    for (const x of [2, 18]) {
      r(x, 8, 4, 12, o)
      r(x + 1, 8, 2, 11, h)
    }
  }
  r(6, 8, 12, 7, s)
  r(7, 15, 10, 1, s)
  r(5, 11, 14, 2, s)
  r(7, 7, 10, 2, h)
  r(9, 8, 7, 1, s)
  r(6, 8, 2, 2, h)
  r(16, 8, 2, 2, h)
  r(8, 10, 2, 3, o)
  r(14, 10, 2, 3, o)
  r(7, 13, 2, 1, '#d77b63')
  r(15, 13, 2, 1, '#d77b63')
  r(11, 14, 2, 1, '#9e4e40')
  if (i === 0 || i === 7 || i === 9) {
    r(5, 10, 14, 1, o)
    for (const x of [6, 13]) {
      r(x, 10, 5, 4, o)
      r(x + 1, 11, 3, 2, '#805361')
      r(x + 1, 11, 1, 1, l)
      r(x + 2, 11, 1, 2, o)
    }
  }
  r(7, 4, 6, 1, '#ffffff30')
  r(5, 6, 3, 1, '#ffffff30')
  if (cap) {
    r(5, 3, 14, 4, t)
    r(7, 2, 10, 2, t)
    r(4, 6, 18, 2, o)
    r(4, 6, 17, 1, t)
    r(14, 3, 2, 2, l)
  } else if (i === 3 || i === 7) {
    for (const x of [2, 18]) {
      r(x, 7, 4, 7, o)
      r(x + 1, 8, 2, 5, t)
    }
    r(5, 2, 14, 1, o)
    r(7, 1, 10, 1, t)
  } else if (i === 1 || i === 9) {
    r(2, 1, 6, 5, o)
    r(3, 2, 5, 3, h)
    r(5, 4, 2, 2, t)
  } else {
    r(6, 1, 4, 3, h)
    r(5, 0, 3, 2, h)
    r(13, 2, 3, 2, h)
  }
}
export function floor(c: HTMLCanvasElement) {
  const r = pen(c, 480, 300),
    ink = '#251f32',
    shadow = '#18162555',
    wood = '#a56543',
    gold = '#ffcc63'
  let seed = 852
  function rand(n: number) {
    seed = (seed * 16807) % 2147483647
    return seed % n
  }
  function frame(
    x: number,
    y: number,
    w: number,
    h: number,
    color: string,
    edge = ink,
  ) {
    r(x, y, w, h, edge)
    r(x + 1, y + 1, w - 2, h - 2, color)
  }
  function planks(x: number, y: number, w: number, h: number, base: string) {
    r(x, y, w, h, base)
    for (let j = 0; j < h; j += 6) {
      r(x, y + j, w, 1, '#28182425')
      r(x, y + j + 1, w, 1, '#ffddae15')
      for (let i = rand(28); i < w; i += 29 + rand(12)) {
        r(x + i, y + j, 1, 6, '#29152430')
        if (i > 14) {
          r(x + i - 13, y + j + 2, 9, 1, '#561d2514')
          r(x + i - 10, y + j + 4, 4, 1, '#fff8c51c')
        }
      }
    }
  }
  function plant(x: number, y: number, large = false) {
    const g = large ? 4 : 0
    r(x - 7, y - 2, 15, 3, shadow)
    frame(x - 5, y - 7, 10, 8, '#ae6044')
    frame(x - 6, y - 8, 12, 4, '#e9a46b')
    r(x - 3, y - 4, 2, 3, '#fab276')
    r(x - 1, y - 18 - g, 2, 11 + g, '#325342')
    for (const [dx, dy] of [
      [-6, -15],
      [2, -17],
      [-3, -20],
      [-7, -11],
      [1, -12],
    ]) {
      const a = x + dx,
        b = y + dy - g
      r(a, b, 6, 5, '#224837')
      r(a + 1, b - 2, 4, 6, '#3b8453')
      r(a, b, 5, 2, '#66ad56')
      r(a + 1, b - 1, 2, 1, '#a3d46a')
    }
  }
  function bookcase(x: number, y: number, w = 19) {
    r(x + 2, y + 1, w, 25, shadow)
    frame(x, y - 1, w, 25, '#674238')
    for (let j = 0; j < 2; j++) {
      r(x + 2, y + 2 + 10 * j, w - 4, 8, '#392637')
      for (let i = 3; i < w - 4; i += 3) {
        const h = 4 + rand(5),
          b = y + 10 + j * 10 - h
        r(
          x + i,
          b,
          2,
          h,
          ['#d37960', '#71a6b1', '#e0b563', '#85a97d', '#ab87a9'][rand(5)],
        )
        r(x + i, b + 2, 2, 1, '#ffffff55')
      }
      r(x + 1, y + 10 + j * 10, w - 2, 1, '#ce8953')
    }
    r(x + 1, y, w - 2, 2, '#c68a65')
  }
  function windowFrame(x: number, y: number) {
    frame(x - 1, y - 1, 23, 19, '#5c4648')
    frame(x, y, 21, 17, '#78b6cf')
    r(x + 1, y + 1, 19, 5, '#6397c8')
    r(x + 2, y + 8, 9, 2, '#c6e9e7')
    r(x + 14, y + 5, 6, 2, '#c6e9e7')
    for (let j = 1; j < 19; j += 3) r(x + j, y + 12 - rand(3), 3, 4, '#548b8a')
    r(x + 10, y + 1, 1, 15, '#493b4b')
    r(x, y + 8, 21, 1, '#493b4b')
    r(x - 1, y + 17, 23, 2, '#edb67c')
  }
  function rug(x: number, y: number, w: number, h: number, col: string) {
    r(x - 2, y + 2, w + 4, h - 4, '#e9d2a06e')
    frame(x, y, w, h, col, '#30263888')
    r(x + 2, y + 2, w - 4, h - 4, '#ffffff46')
    r(x + 3, y + 3, w - 6, h - 6, col)
    for (let j = 6; j < h - 5; j += 4) r(x + 4, y + j, w - 8, 1, '#19183214')
    for (const i of [4, w - 7])
      for (const j of [4, h - 7]) r(x + i, y + j, 3, 3, '#ffe3ba7f')
  }
  function mug(x: number, y: number) {
    frame(x, y, 6, 4, '#c29d7d')
    r(x, y - 1, 4, 5, '#ffe6bd')
    r(x + 1, y - 1, 2, 1, '#6f4636')
  }
  function table(x: number, y: number, w: number, h: number) {
    r(x, y + 5, w + 2, h + 4, shadow)
    for (const i of [x + 2, x + w - 6]) frame(i, y + h, 5, 7, '#683f37')
    frame(x, y, w, h + 4, '#794432')
    frame(x, y, w, h, '#c98550')
    r(x + 1, y + 1, w - 2, 1, '#ffce8b')
    r(x + 1, y + h - 2, w - 2, 1, '#edaa6a')
    for (let i = 0; i < 5; i++)
      r(x + 2 + rand(w - 10), y + 2 + rand(h - 5), 7, 1, '#90502d5e')
  }
  function monitor(x: number, y: number, k: number) {
    r(x - 5, y + 1, 10, 2, ink)
    r(x - 2, y - 3, 4, 5, '#444254')
    frame(x - 12, y - 16, 24, 15, '#494861')
    r(x - 10, y - 14, 20, 11, '#232a49')
    if (k === 4) {
      r(x - 9, y - 13, 18, 9, '#efdcee')
      r(x - 9, y - 13, 5, 9, '#ae7edd')
      r(x - 2, y - 12, 9, 4, '#e68599')
      r(x - 2, y - 7, 6, 2, '#7ab3ea')
    } else {
      for (let i = 0; i < 4; i++) {
        r(
          x - 8 + rand(3),
          y - 13 + i * 2,
          3 + rand(7),
          1,
          ['#65e3c0', '#69bffc', '#c294fa', '#63ddab'][rand(4)],
        )
        r(x + 4, y - 13 + i * 2, 2 + rand(3), 1, '#a397d0')
      }
    }
    r(x + 8, y - 2, 2, 1, '#89edab')
  }
  function desk(x: number, y: number, k: number) {
    const w = k === 0 ? 66 : 49
    table(x - w / 2, y - 5, w, 16)
    monitor(x, y, k)
    frame(x - 8, y + 5, 16, 5, '#a9a4a5')
    for (let i = -6; i <= 6; i += 3) r(x + i, y + 6, 1, 2, '#635a70')
    mug(x + 15, y + 3)
    frame(x - 16, y + 20, 32, 6, '#45354c')
    frame(x - 11, y + 13, 22, 12, '#524863')
    r(x - 10, y + 14, 20, 2, '#776481')
  }
  function server(x: number, y: number) {
    frame(x, y, 14, 32, '#49506a')
    for (let i = 0; i < 5; i++) {
      frame(x + 2, y + 3 + i * 5, 10, 4, '#23233a')
      r(x + 4, y + 4 + i * 5, 2, 1, i % 2 ? gold : '#40e9ab')
    }
  }
  function board(x: number, y: number) {
    frame(x, y, 22, 17, '#e4d2bb')
    for (let i = 0; i < 6; i++)
      r(
        x + 3 + (i % 3) * 6,
        y + 3 + Math.floor(i / 3) * 6,
        4,
        4,
        ['#d8877a', '#f0b24c', '#5ba2a8'][rand(3)],
      )
  }
  const walls = [
    '#a16f55',
    '#5c7b76',
    '#806785',
    '#536981',
    '#966477',
    '#587467',
  ]
  const rugs = [
    '#975044',
    '#397771',
    '#795690',
    '#435b8a',
    '#a45870',
    '#377264',
  ]
  r(0, 0, 480, 300, ink)
  planks(3, 120, 474, 58, '#b88965')
  for (let k = 0; k < 6; k++) {
    const x = (k % 3) * 160,
      y = k < 3 ? 0 : 173
    planks(x + 3, y + 31, 154, 93, k % 2 ? '#b27d5c' : '#bd8762')
    r(x, y, 160, 33, ink)
    r(x + 3, y + 3, 154, 26, walls[k])
    r(x + 3, y + 4, 154, 2, '#ffffff33')
    for (let i = 5; i < 157; i += 6) r(x + i, y + 7, 1, 22, '#1b102522')
    r(x + 3, y + 28, 154, 2, '#362434')
    r(x + 3, y + 30, 154, 2, wood)
    r(x + 3, y + 33, 154, 5, shadow)
    r(x + 3, y + 38, 154, 2, '#22142124')
    r(x + 3, y + 31, 4, 92, '#17182b25')
    if (k === 1 || k === 5) bookcase(x + 9, y + 10, 23)
    else if (k === 3) server(x + 11, y + 8)
    else windowFrame(x + 12, y + 9)
    if (k === 4 || k === 2 || k === 0) board(x + 126, y + 10)
    else windowFrame(x + 126, y + 9)
    rug(x + 16, y + 43, 128, 71, rugs[k])
    if (k === 2) {
      for (const px of [x + 48, x + 74, x + 100])
        frame(px - 8, y + 44, 19, 15, '#504562')
      table(x + 24, y + 51, 112, 28)
      frame(x + 66, y + 56, 25, 16, '#eddcb7')
      r(x + 69, y + 60, 10, 2, '#806e7c')
      r(x + 69, y + 64, 16, 1, '#a99a9a')
      r(x + 69, y + 67, 12, 1, '#a99a9a')
      mug(x + 40, y + 60)
      mug(x + 102, y + 59)
    } else if (k === 0) {
      desk(x + 80, y + 59, k)
      bookcase(x + 9, y + 49, 24)
      plant(x + 22, y + 48)
      table(x + 121, y + 62, 27, 13)
      frame(x + 126, y + 64, 11, 8, '#efdca0')
      mug(x + 139, y + 65)
    } else {
      for (const i of [48, 112]) desk(x + i, y + 59, k)
      if (k === 3) {
        server(x + 6, y + 43)
        server(x + 140, y + 43)
      }
      if (k === 1 || k === 5) bookcase(x + 7, y + 68, 13)
      if (k === 4) {
        frame(x + 7, y + 49, 14, 21, '#f6cea9')
        r(x + 9, y + 52, 10, 6, '#de7975')
        r(x + 10, y + 60, 6, 6, '#6993bc')
      }
    }
    if (k !== 3) plant(x + 145, y + 47, true)
    plant(x + 14, y + 112, true)
    if (k === 4 || k === 0 || k === 2) plant(x + 145, y + 112)
    for (const i of [0, 1]) {
      const a = x + i * 100,
        b = k < 3 ? y + 119 : y + 1
      frame(a, b, 60, 8, '#664542')
      r(a + 1, b + 1, 58, 2, '#c18b6d')
    }
    if (k < 3) {
      r(x + 60, y + 123, 40, 4, '#744934')
      r(x + 60, y + 123, 40, 1, '#edb57a')
    }
    if (k >= 3) {
      r(x + 60, y, 40, 7, '#bd8864')
      r(x + 60, y + 6, 40, 1, '#e6af81')
    }
  }
  // Hallway benches, water cooler, cat and planters.
  for (const x of [16, 399]) {
    frame(x, 132, 61, 19, '#41636a')
    for (let j = 0; j < 3; j++) {
      frame(x + 2 + j * 19, 133, 19, 9, '#659697')
      frame(x + 2 + j * 19, 142, 19, 7, '#77abaa')
    }
    for (const i of [0, 56]) frame(x + i, 138, 6, 13, '#516f79')
    r(x, 151, 61, 3, shadow)
  }
  for (const x of [9, 86, 147, 333, 390, 470]) plant(x, 151, true)
  frame(158, 132, 15, 20, '#b3afb8')
  frame(160, 124, 11, 11, '#6eafd9')
  r(162, 126, 3, 6, '#a4e2ec')
  frame(161, 137, 9, 8, '#585163')
  r(163, 138, 2, 2, '#e28567')
  r(167, 138, 2, 2, '#7ec7df')
  table(276, 132, 41, 13)
  mug(283, 136)
  frame(293, 127, 15, 15, '#4f4753')
  r(296, 130, 9, 3, '#292434')
  mug(298, 136)
  const cat = [
    '   b   b      ',
    '   bobbo   bb ',
    '  booooob   ob',
    '  bxboboxbo ob',
    '  boowwobboob ',
    '   bwwwoooob  ',
    '   bwwwoooob  ',
    '   bbwbbobb   ',
  ]
  cat.forEach((row, j) =>
    [...row].forEach((p, i) => {
      if (p !== ' ')
        r(
          222 + i * 2,
          143 + j * 2,
          2,
          2,
          p === 'b'
            ? ink
            : p === 'w'
              ? '#ffe8b1'
              : p === 'x'
                ? '#563540'
                : '#e9984b',
        )
    }),
  )
  for (const x of [0, 477]) r(x, 0, 3, 300, ink)
}

export function compactFloor(canvas: HTMLCanvasElement) {
  const source = document.createElement('canvas')
  floor(source)
  canvas.width = 320
  canvas.height = 427
  const ctx = canvas.getContext('2d')!
  for (let i = 0; i < 6; i++) {
    ctx.drawImage(
      source,
      (i % 3) * 160,
      i < 3 ? 0 : 173,
      160,
      127,
      (i % 2) * 160,
      Math.floor(i / 2) * 150,
      160,
      127,
    )
  }
  for (const y of [127, 277])
    ctx.drawImage(source, 80, 139, 320, 23, 0, y, 320, 23)
}

export function christmasBeaver(c: HTMLCanvasElement) {
  const r = pen(c, 22, 26)
  const palette: Record<string, string> = {
    x: '#4b281f',
    o: '#e78135',
    y: '#ffb849',
    a: '#ffcf78',
    b: '#211820',
    w: '#fff3d7',
    s: '#a65028',
    r: '#e5484d',
    d: '#b83238',
    f: '#fff5e6',
    g: '#d9d0c1',
  }
  ;[
    '        rrrrr         ',
    '       rrrrrdrff      ',
    '      rrrrrrddff      ',
    '     rrrrrrrrd        ',
    '    ffffffffff        ',
    '   fgffffffffgf       ',
    '  xxxx          xxxx  ',
    ' xoyyoxxxxxxxxxxoyyox ',
    ' xyssoyyyyyyyyyyossyx ',
    ' xysoyyyyyyyyyyyyosyx ',
    ' xoyyyyyyyyyyyyyyyyox ',
    '  xyyyyyyyyyyyyyyyyx  ',
    ' xoyyyayyyyyyyayyyyox ',
    ' xyyybbbyyyyyybbbyyyx ',
    ' xyyywbbyyyyyywbbyyyx ',
    ' xoyybbbyyyyyybbbyyox ',
    ' xooyyaaabbbbaaayysox ',
    ' xssoaaaabbbbaaaaossx ',
    ' xsoaaaaaabbaaaaaaosx ',
    ' xsoaaabbabbabbaaaosx ',
    '  xsoaaaabbbbaaaaosx  ',
    '   xsooaawwawwaoosx   ',
    '    xssoswwswwossx    ',
    '      xxxwwxwwxx      ',
    '         xxxxxx       ',
  ].forEach((row, y) =>
    [...row].forEach((p, x) => {
      if (palette[p]) r(x, y + 1, 1, 1, palette[p])
    }),
  )
}

export function christmasTree(c: HTMLCanvasElement) {
  const r = pen(c, 16, 20)
  const palette: Record<string, string> = {
    s: '#ffe79a',
    g: '#ffbf5c',
    l: '#57dfa0',
    m: '#359663',
    d: '#256d49',
    r: '#f05c64',
    b: '#80bbff',
    t: '#7a4a2b',
    u: '#5a331c',
  }
  ;[
    '       s        ',
    '      gsg       ',
    '       m        ',
    '      lmd       ',
    '     mrmmd      ',
    '    lmmbmmdd    ',
    '     mmgmd      ',
    '    lmrmmmd     ',
    '   lmmmmlmdd    ',
    '  mmdmmgbmmdd   ',
    '    mmrmmmd     ',
    '   lmmmmmmdd    ',
    '  lmbmmlmrmdd   ',
    ' mmmmmmmmgmmdd  ',
    'dmmrmmlmmmmmmdd ',
    ' ddddddddddddd  ',
    '      tuu       ',
    '      tuu       ',
    '      uuu       ',
  ].forEach((row, y) =>
    [...row].forEach((p, x) => {
      if (palette[p]) r(x, y + 1, 1, 1, palette[p])
    }),
  )
}
