!macro preInit
  ; 仅在首次安装（注册表尚无已选路径）且存在 D 盘时，默认建议安装到 D:\齐鲁编制雷达；
  ; 已有安装路径时保留原自选目录；且安装向导全程开放“浏览”自选任意路径。
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCmp $0 "" 0 doneDefaultDir
    IfFileExists "D:\*.*" 0 doneDefaultDir
      WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\齐鲁编制雷达"
  doneDefaultDir:
!macroend
