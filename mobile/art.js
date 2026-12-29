// The desktop app's drawings (native/PixelArt.cs). '.' is empty, '#' takes the text colour, H/S/C are hair, skin and shirt.
const palette = {K:'#1b1b2a',W:'#f4f1e8',Y:'#ffd166',O:'#f58b3c',R:'#ef5b5b',G:'#5fd38d',B:'#58a6ff',N:'#a56a43',L:'#aab3c8',D:'#5c647a'};
const glyphs = {
  picture: ['............','LLLLLLLLLLLL','LBBBBBBBBBBL','LBYYBBBBBBBL','LBYYBBBGBBBL','LBBBBBGGGBBL','LBBGBGGGGGBL','LBGGGGGGGGGL','LGGGGGGGGGGL','LLLLLLLLLLLL','............','............'],
  file: ['..WWWWWWW...','..WLLLLLWW..','..WWWWWWWLW.','..WDDDDWWWW.','..WWWWWWWWW.','..WDDDDDDWW.','..WWWWWWWWW.','..WDDDDDDWW.','..WWWWWWWWW.','..WDDDDWWWW.','..WWWWWWWWW.','............'],
  plus: ['............','.....##.....','.....##.....','.....##.....','.....##.....','.##########.','.##########.','.....##.....','.....##.....','.....##.....','.....##.....','............'],
  pencil: ['........##..','.......####.','......#.####','.....###.##.','....#####...','...#####....','..#####.....','.#####......','.####.......','.##.........','............','............'],
  folder: ['............','.OOOO.......','.OOOOOO.....','.OOOOOOOOOO.','.OYYYYYYYYO.','.OYYYYYYYYO.','.OYYYYYYYYO.','.OYYYYYYYYO.','.OYYYYYYYYO.','.OOOOOOOOOO.','............','............'],
  room: ['..NNNNNNNN..','..NOOOOOON..','..NOOOOOON..','..NOOOOOON..','..NOOOOOON..','..NOOOOOON..','..NOOOOYON..','..NOOOOYON..','..NOOOOOON..','..NOOOOOON..','..NOOOOOON..','DDDDDDDDDDDD'],
  office: ['............','.BBBBBBBBBB.','.BYYBYYBYYB.','.BYYBYYBYYB.','.BBBBBBBBBB.','.BYYBYYBYYB.','.BYYBYYBYYB.','.BBBBBBBBBB.','.BYYBNNBYYB.','.BYYBNNBYYB.','.BBBBNNBBBB.','DDDDDDDDDDDD'],
  send: ['............','.##.........','.####.......','..#####.....','..#######...','...########.','...########.','..#######...','..#####.....','.####.......','.##.........','............'],
  reply: ['............','....#.......','...##.......','..#######...','.#########..','..########..','...##...###.','....#....##.','.........##.','.........##.','............','............'],
  copy: ['............','..#######...','..#.....#...','..#.#######.','..#.#.....#.','..#.#.###.#.','..#.#.....#.','..#.#.###.#.','..###.....#.','....#.....#.','....#######.','............'],
  close: ['............','............','..##....##..','..###..###..','...######...','....####....','....####....','...######...','..###..###..','..##....##..','............','............'],
  down: ['............','....####....','....####....','....####....','....####....','.##########.','..########..','...######...','....####....','.....##.....','............','............'],
  avatar: ['..HHHHHHHH..','.HHHHHHHHHH.','.HHHHHHHHHH.','.HSSSSSSSSH.','.HSSSSSSSSH.','.SSKSSSSKSS.','.SSKSSSSKSS.','..SSSSSSSS..','..SSSKKSSS..','...SSSSSS...','.CCCCCCCCCC.','CCCCCWWCCCCC'],
  discussing: ['............','.WWWWWWWWWW.','WWWWWWWWWWWW','WWWWWWWWWWWW','WWKKWKKWKKWW','WWKKWKKWKKWW','WWWWWWWWWWWW','WWWWWWWWWWWW','.WWWWWWWWWW.','..WWW.......','..WW........','..W.........']
};
export function draw(canvas, name, colors = {}) {
  const rows = glyphs[name];
  canvas.width = canvas.height = 48;
  const pen = canvas.getContext('2d');
  const tint = colors.tint || '#a5adc6';
  rows.forEach((row, y) => [...row].forEach((c, x) => {
    if (c === '.') return;
    pen.fillStyle = c === '#' ? tint : colors[c] || palette[c] || tint;
    pen.fillRect(x * 4, y * 4, 4, 4);
  }));
  return canvas;
}
export const icon = (name, colors) => {
  const canvas = draw(document.createElement('canvas'), name, colors);
  canvas.setAttribute('aria-hidden', 'true');
  return canvas;
};
