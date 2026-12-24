!macro customInstall
  WriteRegStr HKCU "Software\Classes\iconnect" "" "URL:iConnect room invite"
  WriteRegStr HKCU "Software\Classes\iconnect" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\iconnect\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

!macro customUnInstall
  ReadRegStr $0 HKCU "Software\Classes\iconnect\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
    DeleteRegKey HKCU "Software\Classes\iconnect"
  ${EndIf}
!macroend
