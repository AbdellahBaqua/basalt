import { UNITS, FIRST_CUSTOM_UNIT } from './shaders.js';

/**
 * Starts to build a program. Browsers build several at the same time, so start all that are needed before using the first:
 * `program` and `uniforms` wait for the result. If the code has an error they throw with the offending lines, or, with
 * `instead`, hand the error over and take the program that it returns.
 */
export function createProgram(gl, vertexSource, fragmentSource, samplers = [], instead = null) {
  const program = gl.createProgram();
  const shaders = [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]].map(([type, source]) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);

  let built = null;
  const finish = () => {
    if (built) return built;
    try {
      built = { program, uniforms: finishProgram(gl, program, shaders, [vertexSource, fragmentSource], samplers) };
    } catch (error) {
      if (!instead) throw error;
      const other = instead(error);
      built = { program: other.program, uniforms: other.uniforms };
    }
    return built;
  };
  return { samplers, get program() { return finish().program; }, get uniforms() { return finish().uniforms; } };
}

/** Waits for a program and looks up its uniforms. */
function finishProgram(gl, program, shaders, sources, samplers) {
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    const logs = sources.map((source, i) => {
      const log = gl.getShaderInfoLog(shaders[i]);
      return log && annotate(log, source);
    });
    const message = [...logs.filter(Boolean), gl.getProgramInfoLog(program)].join('\n');
    gl.deleteProgram(program);
    throw new Error(`Shader failed to build:\n${message}`);
  }
  shaders.forEach((s) => gl.deleteShader(s));

  const uniforms = {};
  gl.useProgram(program);
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const { name } = gl.getActiveUniform(program, i), location = gl.getUniformLocation(program, name);
    if (!location) continue; // Lives in the Frame block.
    uniforms[name] = location;
    const custom = samplers.indexOf(name);
    if (custom >= 0) gl.uniform1i(location, FIRST_CUSTOM_UNIT + custom);
    else if (name in UNITS) gl.uniform1i(location, UNITS[name]);
  }
  const block = gl.getUniformBlockIndex(program, 'Frame');
  if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(program, block, 0);
  return uniforms;
}

/** Puts the source line next to each compiler message, since the final shader isn't in any file. */
function annotate(log, source) {
  const lines = source.split('\n');
  return log.replace(/\0/g, '').split('\n').map((entry) => {
    const n = /^(?:ERROR|WARNING): \d+:(\d+)/.exec(entry);
    return n ? `${entry}\n    ${lines[n[1] - 1]?.trim()}` : entry;
  }).join('\n');
}

export function createTexture2D(gl, internalFormat, width, height, filter = gl.LINEAR) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

export function createCubeMap(gl, internalFormat, size, levels) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
  gl.texStorage2D(gl.TEXTURE_CUBE_MAP, levels, internalFormat, size, size);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_CUBE_MAP, wrap, gl.CLAMP_TO_EDGE);
  return texture;
}

export function createFramebuffer(gl, attach) {
  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  attach();
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error(`Framebuffer is incomplete (0x${status.toString(16)})`);
  return framebuffer;
}
