"""Random differential test: same program in gpsim and in pic18.js; compare registers."""
import random, subprocess, sys, json, os

N = int(sys.argv[1]) if len(sys.argv) > 1 else 100
SEED = int(sys.argv[2]) if len(sys.argv) > 2 else 1
random.seed(SEED)

BYTE_D = ['addwf', 'addwfc', 'andwf', 'comf', 'decf', 'incf', 'iorwf', 'movf', 'rlcf', 'rlncf',
          'rrcf', 'rrncf', 'subfwb', 'subwf', 'subwfb', 'swapf', 'xorwf']
SKIP_D = ['decfsz', 'dcfsnz', 'incfsz', 'infsnz']
BYTE_NOD = ['clrf', 'movwf', 'mulwf', 'negf', 'setf']
SKIP_NOD = ['cpfseq', 'cpfsgt', 'cpfslt', 'tstfsz']
BIT = ['bcf', 'bsf', 'btg']
BITSKIP = ['btfsc', 'btfss']
LIT = ['addlw', 'andlw', 'iorlw', 'movlw', 'mullw', 'sublw', 'xorlw']
BR = ['bc', 'bnc', 'bz', 'bnz', 'bn', 'bnn']
IND = ['INDF0', 'POSTINC0', 'POSTDEC0', 'PREINC0', 'PLUSW0']

def freg():
    r = random.random()
    if r < 0.15: return random.choice(IND), 'ACCESS'
    if r < 0.30: return '0x%02x' % random.randint(0x40, 0xFF), 'BANKED'
    return '0x%02x' % random.randint(0x00, 0x1F), 'ACCESS'

def instr(lbl):
    k = random.random()
    if k < 0.30:
        f, a = freg(); return [f"  {random.choice(BYTE_D)} {f}, {random.choice('WF')}, {a}"]
    if k < 0.40:
        f, a = freg(); return [f"  {random.choice(BYTE_NOD)} {f}, {a}"]
    if k < 0.50:
        f, a = freg()
        while f in IND: f, a = freg()   # gpsim mis-handles bit ops through INDF/POSTINC/...
        return [f"  {random.choice(BIT)} {f}, {random.randint(0,7)}, {a}"]
    if k < 0.62:
        f, a = freg()
        op = random.choice(SKIP_D + SKIP_NOD + BITSKIP)
        while op in BITSKIP and f in IND: f, a = freg()
        if op in SKIP_D: head = f"  {op} {f}, {random.choice('WF')}, {a}"
        elif op in BITSKIP: head = f"  {op} {f}, {random.randint(0,7)}, {a}"
        else: head = f"  {op} {f}, {a}"
        # skipped instruction: sometimes a 2-word MOVFF
        if random.random() < 0.3:
            tail = f"  movff 0x{random.randint(0,0x1F):02x}, 0x{random.randint(0x20,0x3F):02x}"
        else:
            tail = f"  incf 0x{random.randint(0x20,0x3F):02x}, F, ACCESS"
        return [head, tail]
    if k < 0.75:
        return [f"  {random.choice(LIT)} 0x{random.randint(0,255):02x}"]
    if k < 0.82:
        return [f"  {random.choice(BR)} {lbl}", f"  incf 0x{random.randint(0x20,0x3F):02x}, F, ACCESS", f"{lbl}:"]
    if k < 0.86:
        return [f"  movlw 0x{random.randint(0,255):02x}"]
    if k < 0.92:
        return [f"  movff 0x{random.randint(0,0x1F):02x}, 0x{random.randint(0x20,0x3F):02x}"]
    if k < 0.96:
        return ["  rcall sub1"]
    return ["  tblrd*+", "  movff TABLAT, 0x%02x" % random.randint(0x20, 0x3F)]

def program(i):
    lines = ["  list p=18f452", "  #include <p18f452.inc>", "  org 0"]
    for a in range(0x00, 0x40):
        lines += [f"  movlw 0x{random.randint(0,255):02x}", f"  movwf 0x{a:02x}, ACCESS"]
    lines += ["  movlb 0", "  lfsr 0, 0x%03x" % random.randint(0x70, 0x90),
              "  movlw upper(tbl)", "  movwf TBLPTRU", "  movlw high(tbl)", "  movwf TBLPTRH", "  movlw low(tbl)", "  movwf TBLPTRL",
              f"  movlw 0x{random.randint(0,0x1F):02x}", "  movwf STATUS", f"  movlw 0x{random.randint(0,255):02x}"]
    for j in range(60):
        lines += instr(f"L{j}")
    lines += ["  movff STATUS, 0x3e", "  movwf 0x3f, ACCESS", "done:", "  bra done",
              "sub1:", f"  addlw 0x{random.randint(0,255):02x}", f"  xorwf 0x{random.randint(0,0x1F):02x}, F, ACCESS", "  return",
              "tbl:", "  db " + ", ".join(f"0x{random.randint(0,255):02x}" for _ in range(16)), "  end"]
    return "\n".join(lines) + "\n"

def gpsim_dump(hexf):
    with open('g.stc', 'w') as fh:
        fh.write(f"processor p18f452\nload {hexf}\nstep 2000\ndump\nquit\n")
    out = subprocess.run(['timeout', '30', 'gpsim', '-i', '-c', 'g.stc'], capture_output=True, text=True).stdout
    mem = {}
    for line in out.splitlines():
        if len(line) > 6 and line[4] == ':' and line[:4].strip():
            try: base = int(line[:4], 16)
            except ValueError: continue
            parts = line[6:].split()
            for i, p in enumerate(parts[:16]):
                if p != '--':
                    try: mem[base + i] = int(p, 16)
                    except ValueError: pass
    return mem

CHECK = list(range(0x000, 0x100)) + [0xFE8, 0xFE9, 0xFEA, 0xFF3, 0xFF4, 0xFE0, 0xFF6, 0xFF7, 0xFF5]
fails = 0
for i in range(N):
    src = program(i)
    open('r.asm', 'w').write(src)
    res = subprocess.run(['gpasm', '-p18f452', '-w', '2', 'r.asm', '-o', 'r.hex'], capture_output=True, text=True)
    if res.returncode != 0:
        print("ASM FAIL", res.stdout[-500:], res.stderr[-500:]); sys.exit(1)
    g = gpsim_dump('r.hex')
    j = subprocess.run(['node', 'runemu.js', 'r.hex'], capture_output=True, text=True)
    e = {int(k): v for k, v in json.loads(j.stdout).items()}
    for a in (0x3e,):          # saved STATUS: ignore OV (gpsim computes OV incorrectly)
        if a in g: g[a] &= ~0x08
        e[a] &= ~0x08
    diffs = [(a, g.get(a), e.get(a)) for a in CHECK if g.get(a) is not None and g.get(a) != e.get(a)]
    if diffs:
        fails += 1
        os.makedirs('fail', exist_ok=True)
        open(f'fail/f{SEED}_{i}.asm', 'w').write(src)
        print(f"test {i}: {len(diffs)} diffs, first: " + ", ".join(f"{a:03x}: gpsim {gv:02x} emu {ev:02x}" for a, gv, ev in diffs[:6]))
print(f"{N - fails}/{N} programs matched gpsim")