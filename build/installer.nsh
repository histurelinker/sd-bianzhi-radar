!macro customInit
  ; 配合 allowElevation: false（纯当前用户安装，跳过会覆盖 $INSTDIR 的 InstallMode 页）：
  ; 仅当首次安装且不存在既有的 HKCU/HKLM 安装且未显式传入 /D= 且存在 D 盘时，默认建议安装到 D:\sd-bianzhi-radar
  ${ifNot} ${isUpdated}
    ${if} $hasPerUserInstallation != "1"
    ${andIf} $hasPerMachineInstallation != "1"
      !insertmacro GetDParameter $1
      StrCmp $1 "" 0 doneDefaultDir
        IfFileExists "D:\NUL" 0 doneDefaultDir
          StrCpy $INSTDIR "D:\sd-bianzhi-radar"
      doneDefaultDir:
    ${endIf}
  ${endIf}
!macroend
