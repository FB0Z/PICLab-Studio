; Demo program for the virtual board (assembly, 4 MHz XT crystal).
; Ten-state crossroads controller: main/side phases, shared all-red,
; pedestrian request memory with four WAIT LEDs, sensor-aware road choice.
  list p=18f452
  #include <p18f452.inc>
  CONFIG OSC=XT, WDT=OFF, LVP=OFF, PWRT=ON

state    equ 0x00
tickl    equ 0x01
tickh    equ 0x02
ped      equ 0x03
mainnext equ 0x04
maindem  equ 0x05
sidedem  equ 0x06
prevbtn  equ 0x07
tmp      equ 0x08

  org 0
  goto init

init:
  movlw 0x0F
  movwf TRISA          ; RA0-RA3 sensor inputs
  movlw 0x03
  movwf TRISB          ; RB0 button, RB1 unused; RB2-RB7 outputs
  clrf TRISD
  movlw 0x04
  movwf TRISE          ; RE0, RE1 outputs
  clrf LATB
  clrf LATD
  clrf LATE
  movlw 0x02
  movwf ADCON1         ; left justified; AN0-AN4 analogue, RE0-RE2 digital
  movlw 0x41
  movwf ADCON0         ; Fosc/8, ADC on
  bcf INTCON2, RBPU    ; PORTB pull-ups for the active-low buttons
  movlw 0x88
  movwf T0CON          ; Timer0 on, 16-bit, no prescaler
  clrf ped
  clrf prevbtn
  setf mainnext
  clrf state
  rcall enter

loop:                  ; every 10 ms
  btfss INTCON, TMR0IF
  bra loop
  bcf INTCON, TMR0IF
  movlw 0xD8
  movwf TMR0H
  movlw 0xF8
  movwf TMR0L          ; 65536 - 10000 + overhead
  ; pedestrian button: active low, latch a new press
  clrf tmp
  btfss PORTB, 0
  setf tmp
  movf tmp, W
  bz nopress
  movf prevbtn, W
  bnz nopress
  setf ped
nopress:
  movff tmp, prevbtn
  ; WAIT LEDs follow the pending request
  movlw 0x0F
  andwf LATB, F
  movf ped, W
  bz waitoff
  movlw 0xF0
  iorwf LATB, F
waitoff:
  ; count down the state timer
  movlw 1
  subwf tickl, F
  movlw 0
  subwfb tickh, F
  movf tickl, W
  iorwf tickh, W
  bnz loop
  rcall nextstate
  bra loop

nextstate:
  movf state, W
  xorlw 3
  bnz ns_a
  clrf mainnext        ; leaving main amber: side goes next on a tie
ns_a:
  movf state, W
  xorlw 7
  bnz ns_b
  setf mainnext
ns_b:
  movf state, W
  xorlw 4
  bz from_allred
  movf state, W
  xorlw 9
  bz choose
  movf state, W
  xorlw 3
  bz goto4
  movf state, W
  xorlw 7
  bz goto4
  incf state, F
  bra enter
goto4:
  movlw 4
  movwf state
  bra enter
from_allred:
  movf ped, W
  bz choose
  movlw 8
  movwf state
  clrf ped
  bra enter
choose:
  clrf maindem
  clrf sidedem
  movlw 0
  rcall sensor
  iorwf maindem, F
  movlw 2
  rcall sensor
  iorwf maindem, F
  movlw 1
  rcall sensor
  iorwf sidedem, F
  movlw 3
  rcall sensor
  iorwf sidedem, F
  movf maindem, W
  xorwf sidedem, W
  bz tie
  movf maindem, W
  bnz gomain
  bra goside
tie:
  movf mainnext, W
  bnz gomain
goside:
  movlw 5
  movwf state
  bra enter
gomain:
  movlw 1
  movwf state
  bra enter

; W = channel -> W = 0xFF if voltage above about 1.4 V, else 0
sensor:
  movwf tmp
  rlncf tmp, F
  rlncf tmp, F
  rlncf tmp, F
  movlw 0x41
  iorwf tmp, W
  movwf ADCON0
  movlw 7
  movwf tmp
acq:
  decfsz tmp, F
  bra acq
  bsf ADCON0, GO
adw:
  btfsc ADCON0, GO
  bra adw
  movlw .72            ; 72/256 * 5 V = 1.41 V
  cpfslt ADRESH
  retlw 0xFF
  retlw 0

; set lamps and timer for `state`
enter:
  clrf TBLPTRU
  movlw high(pattab)
  movwf TBLPTRH
  movlw low(pattab)
  addwf state, W
  movwf TBLPTRL
  movlw 0
  addwfc TBLPTRH, F
  tblrd*
  movff TABLAT, LATD
  ; pedestrian red/green also go to RE1/RE0 and RB3/RB2
  movf TABLAT, W
  andlw 0x03
  movwf LATE
  rlncf WREG, W
  rlncf WREG, W
  movwf tmp
  movf LATB, W
  andlw 0xF3
  iorwf tmp, W
  movwf LATB
  ; duration in 10 ms ticks
  movlw high(durtab)
  movwf TBLPTRH
  movlw low(durtab)
  movwf TBLPTRL
  rlncf state, W
  addwf TBLPTRL, F
  movlw 0
  addwfc TBLPTRH, F
  tblrd*+
  movff TABLAT, tickl
  tblrd*
  movff TABLAT, tickh
  return

pattab: ; LATD: mainR mainA mainG sideR sideA sideG pedR pedG
  db 0x92, 0xD2, 0x32, 0x52, 0x92, 0x9A, 0x86, 0x8A, 0x91, 0x92
durtab: ; 10 ms ticks: 2, 2, 10, 3, 2, 2, 10, 3, 8, 3 seconds
  dw .200, .200, .1000, .300, .200, .200, .1000, .300, .800, .300
  end