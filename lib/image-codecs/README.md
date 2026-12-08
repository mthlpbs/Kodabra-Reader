# Bundled image encoders

The extension uses the single-threaded browser encoder builds from `@jsquash/avif` 2.1.1 and `@jsquash/jxl` 1.3.0. Each subdirectory contains the unmodified package's encoder JavaScript, WASM binary, option defaults, and license. These assets are loaded locally in a worker when the user copies one of these formats.
