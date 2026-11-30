declare module 'bwip-js' {
  export interface RawOptions {
    bcid: string;
    text: string;
    scale?: number;
    height?: number;
  }

  export interface RawBarSymbol {
    bbs: number[];
    bhs: number[];
    sbs: number[];
  }

  export function raw(options: RawOptions): RawBarSymbol[];
}
