; Installer für leoBerTravelex (Windows-Programm mit eigenem Server auf diesem PC) – wird von bauen.js mit makensis erzeugt.
; Installation nur für den angemeldeten Benutzer, ohne Administratorrechte.
Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
RequestExecutionLevel user
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

Name "leoBerTravelex"
OutFile "${AUSGABE}"
InstallDir "$LOCALAPPDATA\Programs\leoBerTravelex"
BrandingText "leoBerTravelex ${VERSION} · DioMar"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1031 "ProductName" "leoBerTravelex"
VIAddVersionKey /LANG=1031 "FileDescription" "leoBerTravelex Setup"
VIAddVersionKey /LANG=1031 "CompanyName" "DioMar"
VIAddVersionKey /LANG=1031 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1031 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1031 "LegalCopyright" "© DioMar"

!define MUI_ICON "${SYMBOL}"
!define MUI_UNICON "${SYMBOL}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "leoBerTravelex ${VERSION} installieren"
!define MUI_WELCOMEPAGE_TEXT "Dieses Programm installiert leoBerTravelex auf diesem PC (nur für dich, ohne Administratorrechte).$\r$\n$\r$\nleoBerTravelex – Reisekostenabrechnung wie in Excel, mit Belegscanner und automatischem km-Stand vom Renault – läuft ganz auf diesem PC. Beim ersten Start wählst du, wo die Daten liegen (Ordner wie Google Drive, OneDrive, Dropbox oder WebDAV), und trägst den Renault-Zugang ein.$\r$\n$\r$\nIst leoBerTravelex schon installiert, wird es auf die neue Version gebracht; Daten und Einstellungen bleiben.$\r$\n$\r$\nHerausgeber: DioMar"
!define MUI_FINISHPAGE_RUN "$INSTDIR\leoBerTravelex.exe"
!define MUI_FINISHPAGE_RUN_TEXT "leoBerTravelex jetzt öffnen"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "German"

!define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\leoBerTravelex"

; Laufendes Programm zuerst sauber beenden (--beenden wartet bis zu 60 s, bis es samt Server weg ist), erst dann hart
!macro BEENDEN
  IfFileExists "$INSTDIR\leoBerTravelex.exe" 0 +3
    ExecWait '"$INSTDIR\leoBerTravelex.exe" --beenden'
    Sleep 1000
  nsExec::Exec 'taskkill /F /T /IM leoBerTravelex.exe'
  Pop $0
  Sleep 500
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "leoBerTravelex braucht ein 64-Bit-Windows (Windows 10 oder 11, 64 Bit)." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Section "leoBerTravelex"
  SetShellVarContext current
  !insertmacro BEENDEN
  RMDir /r "$INSTDIR\resources"
  SetOutPath "$INSTDIR"
  File /r "${QUELLE}\*.*"
  WriteUninstaller "$INSTDIR\Deinstallieren.exe"
  CreateShortCut "$SMPROGRAMS\leoBerTravelex.lnk" "$INSTDIR\leoBerTravelex.exe" "" "$INSTDIR\leoBerTravelex.exe" 0
  CreateShortCut "$DESKTOP\leoBerTravelex.lnk" "$INSTDIR\leoBerTravelex.exe" "" "$INSTDIR\leoBerTravelex.exe" 0
  WriteRegStr HKCU "${UNINST}" "DisplayName" "leoBerTravelex"
  WriteRegStr HKCU "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST}" "Publisher" "DioMar"
  WriteRegStr HKCU "${UNINST}" "DisplayIcon" "$INSTDIR\leoBerTravelex.exe"
  WriteRegStr HKCU "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "UninstallString" '"$INSTDIR\Deinstallieren.exe"'
  WriteRegStr HKCU "${UNINST}" "QuietUninstallString" '"$INSTDIR\Deinstallieren.exe" /S'
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  !insertmacro BEENDEN
  Delete "$SMPROGRAMS\leoBerTravelex.lnk"
  Delete "$DESKTOP\leoBerTravelex.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "leoBerTravelex"
  DeleteRegKey HKCU "${UNINST}"
  RMDir /r "$INSTDIR"
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Auch die Programmeinstellungen von leoBerTravelex auf diesem PC löschen (Speicherort, Renault-Zugang, Fensterlage, Offline-Speicher)?$\r$\n$\r$\nDeine Abrechnungen und Belege liegen im gewählten Speicher (Ordner bzw. WebDAV) und bleiben in jedem Fall erhalten." /SD IDNO IDNO fertig
    RMDir /r "$APPDATA\leoBerTravelex"
  fertig:
SectionEnd
