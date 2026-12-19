!macro preInit
  ; 仅在首次安装（注册表尚无已选路径）且存在 D 盘时，默认建议安装到 D:\齐鲁编制雷达；
  ; 不在 preInit 提前写注册表（避免用户取消安装后残留脏注册表项），仅设置默认建议目录。
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCmp $0 "" 0 doneDefaultDir
    IfFileExists "D:\*.*" 0 doneDefaultDir
      StrCpy $INSTDIR "D:\齐鲁编制雷达"
  doneDefaultDir:
!macroend
