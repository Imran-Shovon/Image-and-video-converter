declare module 'imagetracerjs' {
  const ImageTracer: {
    imagedataToSVG(
      data: { width: number; height: number; data: Uint8ClampedArray },
      options: Record<string, number | boolean>,
    ): string;
  };
  export default ImageTracer;
}
