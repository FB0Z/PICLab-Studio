
// PIC18F452 emulator core — runs Intel HEX produced by XC8 / MPLAB X.
// Reliability revision: transactional HEX loading, skip timing, ADC diagnostics,
// timer/interrupt/reset corrections. Instruction-boundary model, not silicon validation.
// Not modelled: external timer clocks, analogue loading/acquisition, CCP/PWM,
// EEPROM/flash writes, full reset/SFR behaviour, peripheral bus timing.
// Models: full PIC18 (non-extended) instruction set, banked/access RAM, FSR indirect
// modes, 31-level stack + fast shadow registers, interrupts (legacy + priority),
// Timer0/1/2/3, 10-bit ADC with PCFG analogue/digital pin config and Vref options,
// PORTA..E with LAT/TRIS/read-modify-write behaviour, PORTB weak pull-ups, INT0 on RB0,
// watchdog timer and stack reset from configuration bits, table reads.

(function (global) {
'use strict';

const R = {
  PORTA:0xF80, PORTB:0xF81, PORTC:0xF82, PORTD:0xF83, PORTE:0xF84,
  LATA:0xF89, LATB:0xF8A, LATC:0xF8B, LATD:0xF8C, LATE:0xF8D,
  TRISA:0xF92, TRISB:0xF93, TRISC:0xF94, TRISD:0xF95, TRISE:0xF96,
  PIE1:0xF9D, PIR1:0xF9E, IPR1:0xF9F, PIE2:0xFA0, PIR2:0xFA1, IPR2:0xFA2,
  T3CON:0xFB1, TMR3L:0xFB2, TMR3H:0xFB3,
  ADCON1:0xFC1, ADCON0:0xFC2, ADRESL:0xFC3, ADRESH:0xFC4,
  T2CON:0xFCA, PR2:0xFCB, TMR2:0xFCC, T1CON:0xFCD, TMR1L:0xFCE, TMR1H:0xFCF,
  RCON:0xFD0, WDTCON:0xFD1, LVDCON:0xFD2, OSCCON:0xFD3,
  T0CON:0xFD5, TMR0L:0xFD6, TMR0H:0xFD7, STATUS:0xFD8,
  FSR2L:0xFD9, FSR2H:0xFDA, BSR:0xFE0, FSR1L:0xFE1, FSR1H:0xFE2,
  WREG:0xFE8, FSR0L:0xFE9, FSR0H:0xFEA,
  INTCON3:0xFF0, INTCON2:0xFF1, INTCON:0xFF2, PRODL:0xFF3, PRODH:0xFF4, TABLAT:0xFF5,
  TBLPTRL:0xFF6, TBLPTRH:0xFF7, TBLPTRU:0xFF8, PCL:0xFF9, PCLATH:0xFFA, PCLATU:0xFFB,
  STKPTR:0xFFC, TOSL:0xFFD, TOSH:0xFFE, TOSU:0xFFF,
};

// Indirect addressing registers: addr -> [fsr index, kind]
// kind: 0 INDF, 1 POSTINC, 2 POSTDEC, 3 PREINC, 4 PLUSW
const IND = {};
[[0xFEF,0],[0xFE7,1],[0xFDF,2]].forEach(([indf, n]) => {
  IND[indf] = [n,0]; IND[indf-1] = [n,1]; IND[indf-2] = [n,2]; IND[indf-3] = [n,3]; IND[indf-4] = [n,4];
});
const FSRL = [R.FSR0L, R.FSR1L, R.FSR2L], FSRH = [R.FSR0H, R.FSR1H, R.FSR2H];

// ADCON1 PCFG3:0 -> bitmask of ANx pins that are analogue (digital input disabled)
const PCFG_ANALOG = [0xFF,0xFF,0x1F,0x1F,0x0B,0x0B,0x00,0x00,0xFF,0x3F,0x3F,0x3F,0x1F,0x0F,0x01,0x0D];
const PCFG_VREFP = new Set([1,3,5,8,10,11,12,13,15]);   // AN3 is Vref+
const PCFG_VREFM = new Set([8,11,12,13,15]);            // AN2 is Vref-

// ANx -> [port index, bit]
const AN_PIN = [[0,0],[0,1],[0,2],[0,3],[0,5],[4,0],[4,1],[4,2]];

// Unprogrammed (erased) configuration byte values, 0x300000..0x30000D
const CONFIG_DEFAULT = [0xFF,0x27,0x0F,0x0F,0xFF,0x01,0x85,0xFF,0x0F,0xC0,0x0F,0xE0,0x0F,0x40];
const FOSC_NAMES = ['LP','XT','HS','RC','EC','EC-IO','HS-PLL','RC-IO'];

class PIC18 {
  constructor() {
    this.prog = new Uint8Array(0x8000).fill(0xFF);
    this.eeprom = new Uint8Array(256).fill(0xFF);
    this.config = Uint8Array.from(CONFIG_DEFAULT);
    this.configProgrammed = new Array(14).fill(false);
    this.ram = new Uint8Array(0x1000);
    this.stack = new Uint32Array(32);
    this.shadow = [0,0,0];
    this.crystalHz = 4e6;
    this.ramInit = 'random';       // 'random' (like real silicon) or 'zero'
    this.env = { volts: [0,0,0,0,0,0,0,0], pedPressed: false };
    this.onOutput = null;
    this.onEvent = null;
    this.programLoaded = false;
    this.reset('por');
  }

  // ---------- program loading ----------

  loadHex(text) {
    // Validate into temporary memory before touching the currently loaded firmware.
    const prog = new Uint8Array(this.prog.length).fill(0xFF);
    const eeprom = new Uint8Array(this.eeprom.length).fill(0xFF);
    const config = Uint8Array.from(CONFIG_DEFAULT);
    const configProgrammed = new Array(14).fill(false);
    const seen = new Uint8Array(prog.length);

    let upper = 0, ignored = 0, sawEOF = false, programBytes = 0;
    const lines = text.split(/\r?\n/);

    for (let ln = 0; ln < lines.length; ln++) {
      const line = lines[ln].trim();
      if (!line) continue;

      const fail = msg => { throw new Error(`Line ${ln + 1}: ${msg}`); };

      if (sawEOF) fail('Data after end-of-file record');
      if (!/^:(?:[0-9a-fA-F]{2}){5,}$/.test(line)) fail('Invalid Intel HEX record');

      const bytes = line.slice(1).match(/../g).map(b => parseInt(b, 16));
      const len = bytes[0], addr = (bytes[1] << 8) | bytes[2], type = bytes[3];

      if (bytes.length !== len + 5) fail('Wrong record length');
      if ((bytes.reduce((a,b) => a+b, 0) & 0xFF) !== 0) fail('Checksum error');

      const data = bytes.slice(4, 4 + len);

      if (type === 0) {
        if (addr + len > 0x10000) fail('Record crosses address boundary');

        for (let i = 0; i < len; i++) {
          const a = upper + addr + i;

          if (a >= 0 && a < prog.length) {
            if (!seen[a]) { seen[a] = 1; programBytes++; }
            prog[a] = data[i];

          } else if (a >= 0x300000 && a < 0x30000E) {
            config[a-0x300000] = data[i];
            configProgrammed[a-0x300000] = true;

          } else if (a >= 0xF00000 && a < 0xF00100) {
            eeprom[a-0xF00000] = data[i];

          } else ignored++;
        }

      } else if (type === 1) {
        if (len !== 0 || addr !== 0) fail('Invalid end-of-file record');
        sawEOF = true;

      } else if (type === 2 || type === 4) {
        if (len !== 2 || addr !== 0) fail('Invalid extended address record');
        upper = ((data[0] << 8) | data[1]) * (type === 4 ? 65536 : 16);

      } else if (type === 3 || type === 5) {
        if (len !== 4 || addr !== 0) fail('Invalid start address record');
        // PIC18 starts at the reset vector, regardless of this metadata.

      } else fail('Unsupported record type');
    }

    if (!sawEOF) throw new Error('No end-of-file record: the file looks incomplete');
    if (!programBytes) throw new Error('No PIC18F452 program memory data found');

    let words = 0;
    for (let i = 0; i < seen.length; i += 2) {
      if (seen[i] || seen[i+1]) words++;
    }

    this.prog.set(prog);
    this.eeprom.set(eeprom);
    this.config.set(config);
    this.configProgrammed = configProgrammed;
    this.programLoaded = true;
    this.reset('por');

    return { words, ignored, config: this.configSummary() };
  }

  configSummary() {
    const c = this.config;
    const fosc = c[1] & 7, wdten = c[3] & 1;
    const wdtps = 1 << ((c[3] >> 1) & 7);

    return {
      fosc: FOSC_NAMES[fosc],
      pll: fosc === 6,
      wdt: !!wdten,
      wdtPostscale: wdtps,
      wdtPeriodMs: 18 * wdtps,
      stvren: !!(c[6] & 1),
      lvp: !!(c[6] & 4),
      programmed: this.configProgrammed.some(x => x),
    };
  }

  get foscHz() {
    return this.crystalHz * ((this.config[1] & 7) === 6 ? 4 : 1);
  }

  get fcy() { return this.foscHz / 4; }
  get time() { return this.cycles / this.fcy; }

  // ---------- reset ----------

  reset(kind) {
    const r = this.ram;

    if (kind === 'por') {
      if (this.ramInit === 'random') {
        for (let i = 0; i < 0x600; i++) r[i] = (Math.random() * 256) | 0;
      } else r.fill(0, 0, 0x600);

      this.cycles = 0;
      this.eventLog = [];
      this.warned = {};
    }

    r.fill(0, 0xF80, 0x1000);

    r[R.INTCON2] = 0xF5;
    r[R.INTCON3] = 0xC0;
    r[R.T0CON] = 0xFF;
    r[R.PR2] = 0xFF;
    r[R.IPR1] = 0xFF;
    r[R.IPR2] = 0x1F;
    r[R.LVDCON] = 0x05;

    r[R.TRISA] = 0x7F;
    r[R.TRISB] = 0xFF;
    r[R.TRISC] = 0xFF;
    r[R.TRISD] = 0xFF;
    r[R.TRISE] = 0x07;

    let rcon = 0x1F;
    if (kind === 'por') rcon = 0x1C;
    else if (kind === 'wdt') rcon = 0x17;
    else if (kind === 'reset') rcon = 0x0F;
    r[R.RCON] = rcon;

    this.pc = 0;
    this.sp = 0;

    // Stack flags survive non-POR resets until cleared by software.
    if (kind === 'por') {
      this.stkful = false;
      this.stkunf = false;
    }

    this.stack.fill(0);
    this.shadow = [0,0,0];
    this.interruptFrames = [];
    this.pcWritten = false;

    this.tmr0 = 0;
    this.tmr0hBuf = 0;
    this.pre0 = 0;
    this.tmr0Inhibit = 0;
    this.tmr0WriteInStep = false;

    this.tmr1 = 0;
    this.tmr1hBuf = 0;
    this.pre1 = 0;

    this.tmr3 = 0;
    this.tmr3hBuf = 0;
    this.pre3 = 0;

    this.pre2 = 0;
    this.post2 = 0;

    this.adcRemain = 0;
    this.adcSample = 0;
    this.adcUsesRC = false;

    this.wdtCount = 0;
    this.sleeping = false;
    this.halted = false;
    this.haltReason = '';

    this.lastRB0 = this.pinLevelRB0();
    this.updateWdtPeriod();

    if (this.onOutput) this.onOutput();
  }

  updateWdtPeriod() {
    const ps = 1 << ((this.config[3] >> 1) & 7);
    this.wdtPeriodCycles = 0.018 * ps * this.fcy;
  }

  event(kind, detail) {
    const e = { t: this.time, pc: this.pc, kind, detail };
    if (this.eventLog.length < 500) this.eventLog.push(e);
    if (this.onEvent) this.onEvent(e);
  }

  // ---------- pins ----------

  analogMask() {
    return PCFG_ANALOG[this.ram[R.ADCON1] & 0x0F];
  }

  isAnalogPin(port, bit) {
    const m = this.analogMask();

    for (let i = 0; i < 8; i++) {
      if ((m >> i) & 1 && AN_PIN[i][0] === port && AN_PIN[i][1] === bit) {
        return true;
      }
    }

    return false;
  }

  // Output driven high? (TRIS = 0 and LAT = 1)
  outHigh(port, bit) {
    const tris = this.ram[R.TRISA + port];
    const lat = this.ram[R.LATA + port];

    return !((tris >> bit) & 1) && !!((lat >> bit) & 1);
  }

  isOutput(port, bit) {
    return !((this.ram[R.TRISA + port] >> bit) & 1);
  }

  pullupsOn() {
    return !(this.ram[R.INTCON2] & 0x80);
  }

  pinLevelRB0() {
    // Deterministic level used for INT0 edge detection.
    if (this.env.pedPressed) return 0;
    if (!(this.ram[R.TRISB] & 1)) return this.ram[R.LATB] & 1;

    return this.pullupsOn() ? 1 : this.lastRB0 ?? 1;
  }

  // Digital value of an external voltage on a TTL input.
  // VIL 0.8 V, VIH 2.0 V at 5 V.
  ttl(v, name) {
    if (v >= 2.0) return 1;
    if (v <= 0.8) return 0;

    this.warnOnce(
      'undef-' + name,
      `${name} read as a digital input at ${v.toFixed(2)} V, between the 0.8 V and 2.0 V logic thresholds: the value is undefined`
    );

    return Math.random() < 0.5 ? 1 : 0;
  }

  floating(name) {
    this.warnOnce(
      'float-' + name,
      `${name} is an input with nothing driving it (floating): reads are random. ` +
      (name === 'RB0'
        ? 'The pedestrian buttons have no external pull-up: enable PORTB pull-ups (INTCON2bits.RBPU = 0).'
        : '')
    );

    return Math.random() < 0.5 ? 1 : 0;
  }

  warnOnce(key, msg) {
    this.warned = this.warned || {};

    if (this.warned[key]) return;

    this.warned[key] = true;
    this.event('warning', msg);
  }

  readPort(p) {
    const tris = this.ram[R.TRISA + p];
    const lat = this.ram[R.LATA + p];

    let v = 0;
    const names = 'ABCDE';
    const nbits = p === 4 ? 3 : (p === 0 ? 7 : 8);

    for (let b = 0; b < nbits; b++) {
      let bit;

      if (this.isAnalogPin(p, b)) bit = 0;
      else if (!((tris >> b) & 1)) bit = (lat >> b) & 1;
      else bit = this.extPin(p, b, 'R' + names[p] + b);

      v |= bit << b;
    }

    return v;
  }

  // What the physical board puts on an input pin.
  extPin(p, b, name) {
    if (p === 0 && b <= 3) return this.ttl(this.env.volts[b], name);

    if (p === 1) {
      const pu = this.pullupsOn();

      if (b === 0) {
        return this.env.pedPressed ? 0 : (pu ? 1 : this.floating(name));
      }

      if (b >= 2) return pu ? 1 : 0;

      return pu ? 1 : this.floating(name);
    }

    if (p === 3) return 0;
    if (p === 4 && b <= 1) return 0;

    return this.floating(name);
  }

  // ---------- data memory ----------

  fsr(n) {
    return ((this.ram[FSRH[n]] & 0x0F) << 8) | this.ram[FSRL[n]];
  }

  setFsr(n, v) {
    v &= 0xFFF;
    this.ram[FSRL[n]] = v & 0xFF;
    this.ram[FSRH[n]] = v >> 8;
  }

  // Resolve an address, applying indirect-access side effects once.
  // Returns -1 for "nothing".
  resolve(addr) {
    const ind = IND[addr];
    if (!ind) return addr;

    const [n, kind] = ind;
    let f = this.fsr(n), target;

    switch (kind) {
      case 0:
        target = f;
        break;

      case 1:
        target = f;
        this.setFsr(n, f + 1);
        break;

      case 2:
        target = f;
        this.setFsr(n, f - 1);
        break;

      case 3:
        f = (f + 1) & 0xFFF;
        this.setFsr(n, f);
        target = f;
        break;

      case 4: {
        const w = this.ram[R.WREG];
        target = (f + (w & 0x80 ? w - 256 : w)) & 0xFFF;
        break;
      }
    }

    return IND[target] ? -1 : target;
  }

  fa(f, a) {
    return a
      ? ((this.ram[R.BSR] & 0x0F) << 8) | f
      : (f < 0x80 ? f : 0xF00 | f);
  }

  read(addr) {
    if (addr < 0) return 0;
    if (addr < 0x600) return this.ram[addr];
    if (addr < 0xF80) return 0;

    const r = this.ram;

    switch (addr) {
      case R.PORTA:
      case R.PORTB:
      case R.PORTC:
      case R.PORTD:
      case R.PORTE:
        return this.readPort(addr - R.PORTA);

      case R.TMR0L:
        if (!(r[R.T0CON] & 0x40)) this.tmr0hBuf = this.tmr0 >> 8;
        return this.tmr0 & 0xFF;

      case R.TMR0H:
        return this.tmr0hBuf;

      case R.TMR1L:
        if (r[R.T1CON] & 0x80) this.tmr1hBuf = this.tmr1 >> 8;
        return this.tmr1 & 0xFF;

      case R.TMR1H:
        return (r[R.T1CON] & 0x80) ? this.tmr1hBuf : this.tmr1 >> 8;

      case R.TMR3L:
        if (r[R.T3CON] & 0x80) this.tmr3hBuf = this.tmr3 >> 8;
        return this.tmr3 & 0xFF;

      case R.TMR3H:
        return (r[R.T3CON] & 0x80) ? this.tmr3hBuf : this.tmr3 >> 8;

      case R.PCL:
        r[R.PCLATH] = (this.pc >> 8) & 0xFF;
        r[R.PCLATU] = (this.pc >> 16) & 0x1F;
        return this.pc & 0xFF;

      case R.TOSL:
        return this.stack[this.sp] & 0xFF;

      case R.TOSH:
        return (this.stack[this.sp] >> 8) & 0xFF;

      case R.TOSU:
        return (this.stack[this.sp] >> 16) & 0x1F;

      case R.STKPTR:
        return (this.stkful ? 0x80 : 0) |
          (this.stkunf ? 0x40 : 0) | this.sp;

      case R.TRISE:
        return r[addr] & 0x17;
    }

    return r[addr];
  }

  write(addr, v) {
    if (addr < 0) return;

    v &= 0xFF;

    if (addr < 0x600) {
      this.ram[addr] = v;
      return;
    }

    if (addr < 0xF80) return;

    const r = this.ram;

    switch (addr) {
      case R.PORTA:
      case R.PORTB:
      case R.PORTC:
      case R.PORTD:
      case R.PORTE:
        this.write(addr - R.PORTA + R.LATA, v);
        return;

      case R.LATA:
      case R.LATB:
      case R.LATC:
      case R.LATD:
      case R.LATE:
      case R.TRISA:
      case R.TRISB:
      case R.TRISC:
      case R.TRISD:
      case R.TRISE:

        if (addr === R.LATA || addr === R.TRISA) v &= 0x7F;
        if (addr === R.LATE) v &= 0x07;
        if (addr === R.TRISE) v &= 0x17;

        if (r[addr] !== v) {
          r[addr] = v;
          if (addr === R.TRISB) this.checkRB0();
          if (this.onOutput) this.onOutput();
        }

        return;

      case R.TMR0L:
        this.tmr0 = (r[R.T0CON] & 0x40)
          ? (this.tmr0 & 0xFF00) | v
          : (this.tmr0hBuf << 8) | v;

        this.pre0 = 0;
        this.tmr0Inhibit = 2;
        this.tmr0WriteInStep = !!this.executingInstruction;
        return;

      case R.TMR0H:
        this.tmr0hBuf = v;
        return;

      case R.TMR1L:
        this.tmr1 = (r[R.T1CON] & 0x80)
          ? (this.tmr1hBuf << 8) | v
          : (this.tmr1 & 0xFF00) | v;

        this.pre1 = 0;
        return;

      case R.TMR1H:
        if (r[R.T1CON] & 0x80) this.tmr1hBuf = v;
        else {
          this.tmr1 = (v << 8) | (this.tmr1 & 0xFF);
          this.pre1 = 0;
        }
        return;

      case R.TMR3L:
        this.tmr3 = (r[R.T3CON] & 0x80)
          ? (this.tmr3hBuf << 8) | v
          : (this.tmr3 & 0xFF00) | v;

        this.pre3 = 0;
        return;

      case R.TMR3H:
        if (r[R.T3CON] & 0x80) this.tmr3hBuf = v;
        else {
          this.tmr3 = (v << 8) | (this.tmr3 & 0xFF);
          this.pre3 = 0;
        }
        return;

      case R.TMR2:
        r[addr] = v;
        this.pre2 = 0;
        this.post2 = 0;
        return;

      case R.T2CON:
        r[addr] = v & 0x7F;
        this.pre2 = 0;
        this.post2 = 0;
        return;

      case R.T0CON:
        if ((r[addr] ^ v) & 0x0F) this.pre0 = 0;

        r[addr] = v;

        if ((v & 0xA0) === 0xA0) {
          this.warnOnce(
            't0-external',
            'Timer0 external clock is not modelled. Use internal clock for this virtual board.'
          );
        }

        return;

      case R.T1CON:
      case R.T3CON:
        r[addr] = addr === R.T1CON ? v & 0xBF : v;

        if ((v & 3) === 3) {
          this.warnOnce(
            'timer-external-' + addr,
            'Timer1/3 external clock is not modelled.'
          );
        }

        return;

      case R.PIE2:
      case R.PIR2:
      case R.IPR2:
        r[addr] = v & 0x1F;
        return;

      case R.PCL:
        this.pc = (
          ((r[R.PCLATU] & 0x1F) << 16) |
          (r[R.PCLATH] << 8) | v
        ) & 0x1FFFFE;

        this.pcWritten = true;
        return;

      case R.TOSL:
        this.stack[this.sp] = (this.stack[this.sp] & 0x1FFF00) | v;
        return;

      case R.TOSH:
        this.stack[this.sp] = (this.stack[this.sp] & 0x1F00FF) | (v << 8);
        return;

      case R.TOSU:
        this.stack[this.sp] = (this.stack[this.sp] & 0x00FFFF) | ((v & 0x1F) << 16);
        return;

      case R.STKPTR:
        this.sp = v & 0x1F;
        this.stkful = this.stkful && !!(v & 0x80);
        this.stkunf = this.stkunf && !!(v & 0x40);
        return;

      case R.BSR:
      case R.FSR0H:
      case R.FSR1H:
      case R.FSR2H:
        r[addr] = v & 0x0F;
        return;

      case R.STATUS:
        r[addr] = v & 0x1F;
        return;

      case R.PCLATU:
        r[addr] = v & 0x1F;
        return;

      case R.TBLPTRU:
        r[addr] = v & 0x3F;
        return;

      case R.ADCON0:
        r[addr] = v & 0xFD;

        if (!(v & 1) || !(v & 4)) {
          this.adcRemain = 0;
          r[addr] &= ~4;

          if (!(v & 1) && (v & 4)) {
            this.warnOnce('adoff', 'ADC conversion requested with ADON = 0.');
          }

        } else if (this.adcRemain <= 0) {
          this.startAdc();
        }

        return;

      case R.ADCON1:
        r[addr] = v & 0xCF;
        if (this.onOutput) this.onOutput();
        return;

      case R.INTCON2:
        r[addr] = v & 0xF5;
        this.checkRB0();
        return;

      case R.INTCON3:
        r[addr] = v & 0xDB;
        return;

      case R.RCON:
        r[addr] = (r[addr] & 0x0C) | (v & 0x93);
        return;

      case R.WDTCON:
        r[addr] = v & 1;
        return;
    }

    r[addr] = v;
  }

  // ---------- ALU helpers ----------

  get W() { return this.ram[R.WREG]; }
  set W(v) { this.ram[R.WREG] = v & 0xFF; }
  get C() { return this.ram[R.STATUS] & 1; }

  nz(v) {
    let s = this.ram[R.STATUS] & 0x0B;

    if (v === 0) s |= 4;
    if (v & 0x80) s |= 0x10;

    this.ram[R.STATUS] = s;
  }

  add(a, b, cin) {
    const r = a + b + cin;
    let s = 0;

    if (r > 0xFF) s |= 1;
    if ((a & 0xF) + (b & 0xF) + cin > 0xF) s |= 2;

    const r8 = r & 0xFF;

    if (r8 === 0) s |= 4;
    if (~(a ^ b) & (a ^ r8) & 0x80) s |= 8;
    if (r8 & 0x80) s |= 0x10;

    this.ram[R.STATUS] = s;

    return r8;
  }

  dest(d, ea, v) {
    if (d) this.write(ea, v);
    else this.W = v;
  }

  push(addr) {
    if (this.sp >= 31) {
      this.stkful = true;
      this.event('error', 'Stack overflow: more than 31 nested calls/interrupts');

      if (this.config[6] & 1) {
        this.event('reset', 'Stack overflow reset (STVREN)');
        this.reset('stack');
        this.cycles++;
        return false;
      }

      return true;
    }

    this.sp++;
    this.stack[this.sp] = addr & 0x1FFFFE;

    if (this.sp === 31) {
      this.stkful = true;

      if (this.config[6] & 1) {
        this.event('reset', 'Stack full on 31st push (STVREN)');
        this.reset('stack');
        this.cycles++;
        return false;
      }
    }

    return true;
  }

  pop() {
    if (this.sp === 0) {
      this.stkunf = true;
      this.event('error', 'Stack underflow: RETURN with an empty stack');

      if (this.config[6] & 1) {
        this.event('reset', 'Stack underflow reset (STVREN)');
        this.reset('stack');
        this.cycles++;
        return -1;
      }

      return 0;
    }

    const a = this.stack[this.sp];
    this.sp--;

    return a;
  }

  fetch(a) {
    return a < 0x8000
      ? this.prog[a] | (this.prog[a + 1] << 8)
      : 0;
  }

  progByte(a) {
    if (a < 0x8000) return this.prog[a];

    if (a >= 0x300000 && a < 0x30000E) {
      return this.config[a - 0x300000];
    }

    if (a === 0x3FFFFE) return 0x20;
    if (a === 0x3FFFFF) return 0x04;

    return 0;
  }

  // Conditional skips consume the entire next instruction.
  skipNext() {
    const next = this.fetch(this.pc);

    const twoWords =
      (next & 0xF000) === 0xC000 ||
      (next & 0xFE00) === 0xEC00 ||
      (next & 0xFFC0) === 0xEE00 ||
      (next & 0xFF00) === 0xEF00;

    this.pc = (this.pc + (twoWords ? 4 : 2)) & 0x1FFFFE;

    return twoWords ? 3 : 2;
  }

  // ---------- execution ----------

  step() {
    this.executingInstruction = !this.sleeping && !this.halted;

    try {
      return this.executeStep();
    } finally {
      this.executingInstruction = false;
    }
  }

  executeStep() {
    if (this.halted) return 0;

    if (this.sleeping) {
      this.tick(1);
      this.checkWake();
      return 1;
    }

    const pc = this.pc;
    const w = this.fetch(pc);

    this.pc = (pc + 2) & 0x1FFFFE;

    let cyc = 1;
    const r = this.ram;
    const hi = w >> 12;
    const f = w & 0xFF;
    const a = (w >> 8) & 1;
    const d = (w >> 9) & 1;

    let ea, v, res;

    switch (hi) {

      case 0x0: {
        const op = w >> 8;

        if (op === 0x00) {
          switch (w & 0xFF) {

            case 0x00:
              break; // NOP

            case 0x03: // SLEEP
              this.sleeping = true;
              this.wdtCount = 0;
              r[R.RCON] = (r[R.RCON] & ~0x0C) | 0x08;
              break;

            case 0x04: // CLRWDT
              this.wdtCount = 0;
              r[R.RCON] |= 0x0C;
              break;

            case 0x05: // PUSH
              if (!this.push(this.pc)) return 1;
              break;

            case 0x06: // POP
              if (this.pop() < 0) return 1;
              break;

            case 0x07: { // DAW
              let wv = this.W;
              let c = this.C;
              let lo = wv & 0xF;
              let h = wv >> 4;

              if (lo > 9 || (r[R.STATUS] & 2)) {
                lo += 6;
                if (lo > 0xF) h++;
                lo &= 0xF;
              }

              if (h > 9 || c) h += 6;
              if (h > 0xF) c = 1;

              this.W = ((h & 0xF) << 4) | lo;
              r[R.STATUS] = (r[R.STATUS] & ~1) | (c ? 1 : 0);

              break;
            }

            case 0x08:
            case 0x09:
            case 0x0A:
            case 0x0B:
            case 0x0C:
            case 0x0D:
            case 0x0E:
            case 0x0F: { // TBLRD / TBLWT

              let p = ((r[R.TBLPTRU] & 0x3F) << 16) |
                (r[R.TBLPTRH] << 8) | r[R.TBLPTRL];

              const mode = w & 3;
              const isRead = (w & 0xF) < 0xC;

              if (mode === 3) p = (p + 1) & 0x3FFFFF;
              if (isRead) r[R.TABLAT] = this.progByte(p);

              if (mode === 1) p = (p + 1) & 0x3FFFFF;
              else if (mode === 2) p = (p - 1) & 0x3FFFFF;

              r[R.TBLPTRL] = p & 0xFF;
              r[R.TBLPTRH] = (p >> 8) & 0xFF;
              r[R.TBLPTRU] = p >> 16;

              cyc = 2;
              break;
            }

            case 0x10:
            case 0x11: { // RETFIE

              const t = this.pop();
              if (t < 0) return 1;

              this.pc = t;

              if (w & 1) this.restoreShadow();

              const frame = this.interruptFrames.pop();

              if (r[R.RCON] & 0x80) {
                r[R.INTCON] |= frame === 0x18 ? 0x40 : 0x80;
              } else {
                r[R.INTCON] |= 0x80;
              }

              if (frame === undefined) {
                this.warnOnce(
                  'retfie-no-frame',
                  'RETFIE executed without a tracked interrupt entry.'
                );
              }

              cyc = 2;
              break;
            }

            case 0x12:
            case 0x13: { // RETURN

              const t = this.pop();
              if (t < 0) return 1;

              this.pc = t;

              if (w & 1) this.restoreShadow();

              cyc = 2;
              break;
            }

            case 0xFF: // RESET
              this.event('reset', 'RESET instruction executed');
              this.reset('reset');
              this.cycles++;
              return 1;

            default:
              break;
          }

        } else if (op === 0x01) { // MOVLB

          r[R.BSR] = w & 0x0F;

        } else if (op <= 0x03) { // MULWF

          ea = this.resolve(this.fa(f, a));
          res = this.W * this.read(ea);

          r[R.PRODL] = res & 0xFF;
          r[R.PRODH] = res >> 8;

        } else if (op <= 0x07) { // DECF

          ea = this.resolve(this.fa(f, a));
          this.dest(d, ea, this.add(this.read(ea), 0xFE, 1));

        } else {
          const k = f;

          switch (op) {

            case 0x08: // SUBLW
              this.W = this.add(k, (~this.W) & 0xFF, 1);
              break;

            case 0x09: // IORLW
              this.W = this.W | k;
              this.nz(this.W);
              break;

            case 0x0A: // XORLW
              this.W = this.W ^ k;
              this.nz(this.W);
              break;

            case 0x0B: // ANDLW
              this.W = this.W & k;
              this.nz(this.W);
              break;

            case 0x0C: { // RETLW
              this.W = k;

              const t = this.pop();
              if (t < 0) return 1;

              this.pc = t;
              cyc = 2;
              break;
            }

            case 0x0D: // MULLW
              res = this.W * k;
              r[R.PRODL] = res & 0xFF;
              r[R.PRODH] = res >> 8;
              break;

            case 0x0E: // MOVLW
              this.W = k;
              break;

            case 0x0F: // ADDLW
              this.W = this.add(this.W, k, 0);
              break;
          }
        }

        break;
      }

      case 0x1:
        ea = this.resolve(this.fa(f, a));
        v = this.read(ea);

        switch ((w >> 10) & 3) {

          case 0: // IORWF
            res = this.W | v;
            break;

          case 1: // ANDWF
            res = this.W & v;
            break;

          case 2: // XORWF
            res = this.W ^ v;
            break;

          case 3: // COMF
            res = (~v) & 0xFF;
            break;
        }

        this.dest(d, ea, res);
        this.nz(res);
        break;

      case 0x2:
        ea = this.resolve(this.fa(f, a));
        v = this.read(ea);

        switch ((w >> 10) & 3) {

          case 0: // ADDWFC
            this.dest(d, ea, this.add(this.W, v, this.C));
            break;

          case 1: // ADDWF
            this.dest(d, ea, this.add(this.W, v, 0));
            break;

          case 2: // INCF
            this.dest(d, ea, this.add(v, 1, 0));
            break;

          case 3: // DECFSZ
            res = (v - 1) & 0xFF;
            this.dest(d, ea, res);

            if (res === 0) cyc = this.skipNext();
            break;
        }

        break;

      case 0x3:
        ea = this.resolve(this.fa(f, a));
        v = this.read(ea);

        switch ((w >> 10) & 3) {

          case 0: { // RRCF
            const c = this.C;

            res = (v >> 1) | (c << 7);
            this.dest(d, ea, res);
            this.nz(res);

            r[R.STATUS] = (r[R.STATUS] & ~1) | (v & 1);
            break;
          }

          case 1: { // RLCF
            const c = this.C;

            res = ((v << 1) | c) & 0xFF;
            this.dest(d, ea, res);
            this.nz(res);

            r[R.STATUS] = (r[R.STATUS] & ~1) | (v >> 7);
            break;
          }

          case 2: // SWAPF
            this.dest(d, ea, ((v << 4) | (v >> 4)) & 0xFF);
            break;

          case 3: // INCFSZ
            res = (v + 1) & 0xFF;
            this.dest(d, ea, res);

            if (res === 0) cyc = this.skipNext();
            break;
        }

        break;

      case 0x4:
        ea = this.resolve(this.fa(f, a));
        v = this.read(ea);

        switch ((w >> 10) & 3) {

          case 0: // RRNCF
            res = ((v >> 1) | (v << 7)) & 0xFF;
            this.dest(d, ea, res);
            this.nz(res);
            break;

          case 1: // RLNCF
            res = ((v << 1) | (v >> 7)) & 0xFF;
            this.dest(d, ea, res);
            this.nz(res);
            break;

          case 2: // INFSNZ
            res = (v + 1) & 0xFF;
            this.dest(d, ea, res);

            if (res !== 0) cyc = this.skipNext();
            break;

          case 3: // DCFSNZ
            res = (v - 1) & 0xFF;
            this.dest(d, ea, res);

            if (res !== 0) cyc = this.skipNext();
            break;
        }

        break;

      case 0x5:
        ea = this.resolve(this.fa(f, a));
        v = this.read(ea);

        switch ((w >> 10) & 3) {

          case 0: // MOVF
            this.dest(d, ea, v);
            this.nz(v);
            break;

          case 1: // SUBFWB
            this.dest(d, ea, this.add(this.W, (~v) & 0xFF, this.C));
            break;

          case 2: // SUBWFB
            this.dest(d, ea, this.add(v, (~this.W) & 0xFF, this.C));
            break;

          case 3: // SUBWF
            this.dest(d, ea, this.add(v, (~this.W) & 0xFF, 1));
            break;
        }

        break;

      case 0x6:
        ea = this.resolve(this.fa(f, a));

        switch ((w >> 9) & 7) {

          case 0: // CPFSLT
            if (this.read(ea) < this.W) cyc = this.skipNext();
            break;

          case 1: // CPFSEQ
            if (this.read(ea) === this.W) cyc = this.skipNext();
            break;

          case 2: // CPFSGT
            if (this.read(ea) > this.W) cyc = this.skipNext();
            break;

          case 3: // TSTFSZ
            if (this.read(ea) === 0) cyc = this.skipNext();
            break;

          case 4: // SETF
            this.write(ea, 0xFF);
            break;

          case 5: // CLRF
            this.write(ea, 0);
            r[R.STATUS] |= 4;
            break;

          case 6: // NEGF
            v = this.read(ea);
            this.write(ea, this.add(0, (~v) & 0xFF, 1));
            break;

          case 7: // MOVWF
            this.write(ea, this.W);
            break;
        }

        break;

      case 0x7:
      case 0x8:
      case 0x9:
      case 0xA:
      case 0xB: {

        const b = (w >> 9) & 7;

        ea = this.resolve(this.fa(f, a));
        v = this.read(ea);

        if (hi === 0x7) { // BTG

          this.write(ea, v ^ (1 << b));

        } else if (hi === 0x8) { // BSF

          this.write(ea, v | (1 << b));

        } else if (hi === 0x9) { // BCF

          this.write(ea, v & ~(1 << b));

        } else if (hi === 0xA) { // BTFSS

          if ((v >> b) & 1) cyc = this.skipNext();

        } else { // BTFSC

          if (!((v >> b) & 1)) cyc = this.skipNext();
        }

        break;
      }

      case 0xC: { // MOVFF

        const w2 = this.fetch(this.pc);
        this.pc += 2;

        const src = this.resolve(w & 0xFFF);
        v = this.read(src);

        this.write(this.resolve(w2 & 0xFFF), v);

        cyc = 2;
        break;
      }

      case 0xD: {

        let n = w & 0x7FF;

        if (n & 0x400) n -= 0x800;

        if (w & 0x800) { // RCALL
          if (!this.push(this.pc)) return 1;
        }

        // BRA
        this.pc = (this.pc + 2 * n) & 0x1FFFFE;
        cyc = 2;

        break;
      }

      case 0xE: {

        const sub = (w >> 8) & 0xF;

        if (sub <= 7) {

          const s = r[R.STATUS];
          let take;

          switch (sub) {

            case 0: take = s & 4; break;       // BZ
            case 1: take = !(s & 4); break;    // BNZ
            case 2: take = s & 1; break;       // BC
            case 3: take = !(s & 1); break;    // BNC
            case 4: take = s & 8; break;       // BOV
            case 5: take = !(s & 8); break;    // BNOV
            case 6: take = s & 0x10; break;    // BN
            case 7: take = !(s & 0x10); break; // BNN
          }

          if (take) {
            let n = f;

            if (n & 0x80) n -= 256;

            this.pc = (this.pc + 2 * n) & 0x1FFFFE;
            cyc = 2;
          }

        } else if (sub === 0xC || sub === 0xD) { // CALL

          const w2 = this.fetch(this.pc);
          this.pc += 2;

          const target = (((w2 & 0xFFF) << 8) | f) << 1;

          if (w & 0x100) this.saveShadow();
          if (!this.push(this.pc)) return 1;

          this.pc = target;
          cyc = 2;

        } else if (sub === 0xE) { // LFSR

          const w2 = this.fetch(this.pc);
          this.pc += 2;

          const n = (w >> 4) & 3;

          if (n < 3) this.setFsr(n, ((w & 0xF) << 8) | (w2 & 0xFF));

          cyc = 2;

        } else if (sub === 0xF) { // GOTO

          const w2 = this.fetch(this.pc);

          this.pc = ((((w2 & 0xFFF) << 8) | f) << 1);
          cyc = 2;
        }

        break;
      }

      case 0xF:
        break; // NOP (second word)
    }

    if (this.pcWritten) {
      this.pcWritten = false;
      cyc++;
    }

    this.tick(cyc);

    if (this.sleeping) this.checkWake();
    else this.checkInterrupts();

    return cyc;
  }

  saveShadow() {
    this.shadow = [
      this.ram[R.WREG],
      this.ram[R.STATUS],
      this.ram[R.BSR]
    ];
  }

  restoreShadow() {
    [
      this.ram[R.WREG],
      this.ram[R.STATUS],
      this.ram[R.BSR]
    ] = this.shadow;
  }

  // ---------- peripherals ----------

  tick(c) {
    this.cycles += c;

    const r = this.ram;

    // ---------- Timer0 ----------

    const t0 = r[R.T0CON];
    let t0cycles = c;

    // A TMR0L write suppresses its own write cycle,
    // then two following cycles.
    // Instruction-boundary approximation; no Q-cycle simulation.

    if (this.tmr0WriteInStep) {
      t0cycles = Math.max(0, t0cycles - 1);
      this.tmr0WriteInStep = false;
    }

    const inhibited = Math.min(t0cycles, this.tmr0Inhibit);

    this.tmr0Inhibit -= inhibited;
    t0cycles -= inhibited;

    if (!this.sleeping && (t0 & 0x80) && !(t0 & 0x20)) {

      let inc = t0cycles;

      if (!(t0 & 0x08)) {
        const div = 2 << (t0 & 7);

        this.pre0 += t0cycles;

        inc = Math.floor(this.pre0 / div);
        this.pre0 %= div;
      }

      if (inc) {

        if (t0 & 0x40) {

          const lo = (this.tmr0 & 0xFF) + inc;

          if (lo > 0xFF) r[R.INTCON] |= 0x04;

          this.tmr0 = (this.tmr0 & 0xFF00) | (lo & 0xFF);

        } else {

          const t = this.tmr0 + inc;

          if (t > 0xFFFF) r[R.INTCON] |= 0x04;

          this.tmr0 = t & 0xFFFF;
        }
      }
    }

    // ---------- Timer1 ----------

    const t1 = r[R.T1CON];

    if (!this.sleeping && (t1 & 0x01) && !(t1 & 0x02)) {

      const div = 1 << ((t1 >> 4) & 3);

      this.pre1 += c;

      const inc = Math.floor(this.pre1 / div);

      this.pre1 %= div;

      if (inc) {
        const t = this.tmr1 + inc;

        if (t > 0xFFFF) r[R.PIR1] |= 0x01;

        this.tmr1 = t & 0xFFFF;
      }
    }

    // ---------- Timer3 ----------

    const t3 = r[R.T3CON];

    if (!this.sleeping && (t3 & 0x01) && !(t3 & 0x02)) {

      const div = 1 << ((t3 >> 4) & 3);

      this.pre3 += c;

      const inc = Math.floor(this.pre3 / div);

      this.pre3 %= div;

      if (inc) {
        const t = this.tmr3 + inc;

        if (t > 0xFFFF) r[R.PIR2] |= 0x02;

        this.tmr3 = t & 0xFFFF;
      }
    }

    // ---------- Timer2 ----------

    const t2 = r[R.T2CON];

    if (!this.sleeping && (t2 & 0x04)) {

      const ps = t2 & 3;
      const div = ps === 0 ? 1 : (ps === 1 ? 4 : 16);

      this.pre2 += c;

      while (this.pre2 >= div) {

        this.pre2 -= div;

        if (r[R.TMR2] === r[R.PR2]) {

          r[R.TMR2] = 0;
          this.post2++;

          if (this.post2 > ((t2 >> 3) & 0xF)) {

            this.post2 = 0;
            r[R.PIR1] |= 0x02;
          }

        } else {

          r[R.TMR2] = (r[R.TMR2] + 1) & 0xFF;
        }
      }
    }

    // ---------- ADC ----------

    if (this.adcRemain > 0) {

      if (this.sleeping && !this.adcUsesRC) {

        this.adcRemain = 0;
        r[R.ADCON0] &= ~4;

      } else {

        this.adcRemain -= c;

        if (this.adcRemain <= 0) this.finishAdc();
      }
    }

    // ---------- Watchdog ----------

    if ((this.config[3] & 1) || (r[R.WDTCON] & 1)) {

      this.wdtCount += c;

      if (this.wdtCount >= this.wdtPeriodCycles) {

        this.wdtCount = 0;

        if (this.sleeping) {

          this.sleeping = false;
          r[R.RCON] &= ~0x08;

          this.event('info', 'Watchdog woke the PIC from SLEEP');

        } else {

          this.event(
            'reset',
            `Watchdog timer reset after ${(this.wdtPeriodCycles / this.fcy * 1000).toFixed(0)} ms without CLRWDT. ` +
            (this.configProgrammed[3]
              ? ''
              : 'Your .hex sets no configuration bits, so the watchdog is ON by default: add #pragma config WDT = OFF.')
          );

          this.reset('wdt');
        }
      }
    }
  }

  // ---------- ADC conversion ----------

  startAdc() {

    const r = this.ram;
    const ch = (r[R.ADCON0] >> 3) & 7;
    const pcfg = r[R.ADCON1] & 0x0F;

    const [port, bit] = AN_PIN[ch];
    const name = 'R' + 'ABCDE'[port] + bit;

    let vin = this.env.volts[ch] || 0;

    if (this.isOutput(port, bit)) {

      vin = this.outHigh(port, bit) ? 5 : 0;

      this.warnOnce(
        'adc-output-' + ch,
        `AN${ch} (${name}) is an output: ADC reads the driven level, not the sensor.`
      );

    } else if (!(this.analogMask() & (1 << ch))) {

      this.warnOnce(
        'adc-digital-' + ch,
        `AN${ch} (${name}) is digital: ADC still converts, but analogue voltage may cause excess input-buffer current.`
      );
    }

    if (
      (ch === 3 && PCFG_VREFP.has(pcfg)) ||
      (ch === 2 && PCFG_VREFM.has(pcfg))
    ) {

      this.warnOnce(
        'adc-reference-' + ch,
        `AN${ch} is configured as an external voltage reference, not a vehicle-sensor input.`
      );
    }

    const vrefp = PCFG_VREFP.has(pcfg) ? this.env.volts[3] : 5.0;
    const vrefm = PCFG_VREFM.has(pcfg) ? this.env.volts[2] : 0.0;

    if (!(vrefp > vrefm)) {

      this.warnOnce(
        'adc-vref',
        'ADC reference voltages are invalid: VREF+ must exceed VREF-. Result is not reliable.'
      );
    }

    let code = vrefp > vrefm
      ? Math.floor((vin - vrefm) / (vrefp - vrefm) * 1024)
      : 0;

    this.adcSample = Math.max(0, Math.min(1023, code));

    const adcs =
      ((r[R.ADCON1] & 0x40) ? 4 : 0) |
      (r[R.ADCON0] >> 6);

    const div = [2, 8, 32, 0, 4, 16, 64, 0][adcs];

    this.adcUsesRC = !div;

    const tad = div ? div / this.foscHz : 4e-6;

    if (tad < 1.6e-6) {

      this.warnOnce(
        'tad',
        `ADC clock too fast: TAD = ${(tad * 1e6).toFixed(2)} µs but the PIC18F452 needs at least 1.6 µs. Choose a slower ADCS setting.`
      );
    }

    this.adcRemain = Math.max(
      1,
      Math.ceil(12 * tad * this.fcy)
    );
  }

  finishAdc() {

    const r = this.ram;
    const v = this.adcSample;

    if (r[R.ADCON1] & 0x80) {

      r[R.ADRESH] = v >> 8;
      r[R.ADRESL] = v & 0xFF;

    } else {

      r[R.ADRESH] = v >> 2;
      r[R.ADRESL] = (v & 3) << 6;
    }

    r[R.ADCON0] &= ~0x04;
    r[R.PIR1] |= 0x40;
  }

  // ---------- external inputs ----------

  // Called by the board when an external input changes.
  inputsChanged() {
    this.checkRB0();
  }

  checkRB0() {

    const lvl = this.pinLevelRB0();

    if (lvl !== this.lastRB0) {

      const rising = lvl === 1;
      const edgeRising = !!(this.ram[R.INTCON2] & 0x40);

      if ((this.ram[R.TRISB] & 1) && rising === edgeRising) {

        this.ram[R.INTCON] |= 0x02; // INT0IF
      }

      this.lastRB0 = lvl;
    }
  }

  // ---------- sleep and wake-up ----------

  checkWake() {

    if (!this.sleeping) {

      this.checkInterrupts();
      return;
    }

    const r = this.ram;
    const ic = r[R.INTCON];
    const ic3 = r[R.INTCON3];

    const external =
      ((ic & 0x10) && (ic & 2)) ||
      ((ic & 8) && (ic & 1)) ||
      ((ic3 & 8) && (ic3 & 1)) ||
      ((ic3 & 0x10) && (ic3 & 2));

    const adc =
      (r[R.PIE1] & r[R.PIR1] & 0x40) &&
      ((r[R.RCON] & 0x80) || (ic & 0x40));

    if (external || adc) {

      this.sleeping = false;
      this.checkInterrupts();
    }
  }

  // ---------- interrupt controller ----------

  checkInterrupts() {

    const r = this.ram;
    const ic = r[R.INTCON];

    // GIE / GIEH off: nothing can interrupt.
    if (!(ic & 0x80)) return;

    const ic2 = r[R.INTCON2];
    const ic3 = r[R.INTCON3];

    const tmr0 = (ic & 0x20) && (ic & 0x04);
    const int0 = (ic & 0x10) && (ic & 0x02);
    const rb = (ic & 0x08) && (ic & 0x01);

    const int1 = (ic3 & 0x08) && (ic3 & 0x01);
    const int2 = (ic3 & 0x10) && (ic3 & 0x02);

    const p1 = r[R.PIE1] & r[R.PIR1];
    const p2 = r[R.PIE2] & r[R.PIR2];

    if (!(r[R.RCON] & 0x80)) {

      // Legacy interrupt mode.
      if (!(ic & 0x80)) return;

      const any =
        tmr0 ||
        int0 ||
        rb ||
        int1 ||
        int2 ||
        ((ic & 0x40) && (p1 || p2));

      if (any) {

        r[R.INTCON] &= ~0x80;
        this.vector(0x08);
      }

    } else {

      // Interrupt priority mode.
      const hi =
        (tmr0 && (ic2 & 0x04)) ||
        int0 ||
        (rb && (ic2 & 0x01)) ||
        (int1 && (ic3 & 0x40)) ||
        (int2 && (ic3 & 0x80)) ||
        (p1 & r[R.IPR1]) ||
        (p2 & r[R.IPR2]);

      const lo =
        (tmr0 && !(ic2 & 0x04)) ||
        (rb && !(ic2 & 0x01)) ||
        (int1 && !(ic3 & 0x40)) ||
        (int2 && !(ic3 & 0x80)) ||
        (p1 & ~r[R.IPR1]) ||
        (p2 & ~r[R.IPR2]);

      if ((ic & 0x80) && hi) {

        r[R.INTCON] &= ~0x80;
        this.vector(0x08);

      } else if ((ic & 0x80) && (ic & 0x40) && lo) {

        r[R.INTCON] &= ~0x40;
        this.vector(0x18);
      }
    }
  }

  vector(addr) {

    this.saveShadow();

    if (!this.push(this.pc)) return;

    this.interruptFrames.push(addr);
    this.sleeping = false;
    this.pc = addr;

    this.tick(2);
  }

  // ---------- CPU execution controller ----------

  // Run until the requested instruction cycles have elapsed,
  // or until a breakpoint/halt.
  run(cycles) {

    const end = this.cycles + cycles;

    while (this.cycles < end && !this.halted) {

      const before = this.cycles;

      this.step();

      if (this.cycles <= before) {

        this.halted = true;
        this.haltReason = 'CPU made no progress';

        this.event('error', this.haltReason);

        break;
      }
    }
  }
}

// ---------- public interface ----------

PIC18.REG = R;

global.PIC18 = PIC18;

if (typeof module !== 'undefined') module.exports = PIC18;

})(typeof window !== 'undefined' ? window : globalThis);
