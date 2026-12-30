Option Explicit

Dim fso, shell, baseDir, venvDir, venvPy, venvPyw, appPy, reqFile, stampFile

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
venvDir = fso.BuildPath(baseDir, ".venv")
venvPy = fso.BuildPath(baseDir, ".venv\Scripts\python.exe")
venvPyw = fso.BuildPath(baseDir, ".venv\Scripts\pythonw.exe")
appPy = fso.BuildPath(baseDir, "integrated_app.py")
reqFile = fso.BuildPath(baseDir, "requirements.txt")
stampFile = fso.BuildPath(baseDir, ".venv\.requirements.stamp")

Function RunChecked(cmdLine, winStyle)
    On Error Resume Next
    Err.Clear
    Dim rc
    rc = shell.Run(cmdLine, winStyle, True)
    If Err.Number <> 0 Then
        Err.Clear
        RunChecked = 1
    Else
        RunChecked = rc
    End If
End Function

Function FilesMatch(pathA, pathB)
    On Error Resume Next
    If Not fso.FileExists(pathA) Or Not fso.FileExists(pathB) Then
        FilesMatch = False
        Exit Function
    End If
    Dim fA, fB
    Set fA = fso.GetFile(pathA)
    Set fB = fso.GetFile(pathB)
    If fA.Size <> fB.Size Then
        FilesMatch = False
        Exit Function
    End If
    Dim sA, sB
    sA = fso.OpenTextFile(pathA, 1, False).ReadAll()
    sB = fso.OpenTextFile(pathB, 1, False).ReadAll()
    FilesMatch = (sA = sB)
    If Err.Number <> 0 Then
        FilesMatch = False
        Err.Clear
    End If
End Function

Function FindBasePython()
    If RunChecked("python -c ""import sys""", 0) = 0 Then
        FindBasePython = "python"
        Exit Function
    End If
    If RunChecked("py -3 -c ""import sys""", 0) = 0 Then
        FindBasePython = "py -3"
        Exit Function
    End If
    FindBasePython = ""
End Function

shell.CurrentDirectory = baseDir

If Not fso.FileExists(appPy) Then
    MsgBox "integrated_app.py was not found.", vbCritical, "SiCo"
    WScript.Quit 1
End If

' Fast path: venv and requirements stamp match -> launch pythonw directly with no console
If fso.FileExists(venvPyw) And FilesMatch(reqFile, stampFile) Then
    shell.Run """" & venvPyw & """ """ & appPy & """", 0, False
    WScript.Quit 0
End If

' Invoke python.exe directly (no cmd /c outer-quote stripping bug with Unicode/space paths)
Dim needCreate, basePy
needCreate = False
If Not fso.FileExists(venvPy) Then
    needCreate = True
ElseIf RunChecked("""" & venvPy & """ -c ""import sys""", 0) <> 0 Then
    On Error Resume Next
    fso.DeleteFolder venvDir, True
    On Error GoTo 0
    needCreate = True
End If

If needCreate Then
    basePy = FindBasePython()
    If basePy = "" Then
        MsgBox "Python 3.10+ was not found. Install Python and add it to PATH.", vbCritical, "SiCo"
        WScript.Quit 1
    End If
    If RunChecked(basePy & " -m venv """ & venvDir & """", 1) <> 0 Then
        MsgBox "Failed to create virtual environment (.venv).", vbCritical, "SiCo"
        WScript.Quit 1
    End If
    If RunChecked("""" & venvPy & """ -m pip install --upgrade pip", 1) <> 0 Then
        MsgBox "Failed to upgrade pip in .venv.", vbCritical, "SiCo"
        WScript.Quit 1
    End If
    If RunChecked("""" & venvPy & """ -m pip install -r """ & reqFile & """", 1) <> 0 Then
        MsgBox "Failed to install dependencies from requirements.txt.", vbCritical, "SiCo"
        WScript.Quit 1
    End If
    If RunChecked("""" & venvPy & """ -c ""import cv2, numpy, webview, requests, av, static_ffmpeg""", 0) <> 0 Then
        MsgBox "Dependency verification failed after setup.", vbCritical, "SiCo"
        WScript.Quit 1
    End If
    fso.CopyFile reqFile, stampFile, True
ElseIf Not FilesMatch(reqFile, stampFile) Then
    If RunChecked("""" & venvPy & """ -m pip install -r """ & reqFile & """", 1) <> 0 Then
        MsgBox "Failed to update dependencies from requirements.txt.", vbCritical, "SiCo"
        WScript.Quit 1
    End If
    If RunChecked("""" & venvPy & """ -c ""import cv2, numpy, webview, requests, av, static_ffmpeg""", 0) <> 0 Then
        MsgBox "Dependency verification failed after update.", vbCritical, "SiCo"
        WScript.Quit 1
    End If
    fso.CopyFile reqFile, stampFile, True
End If

If fso.FileExists(venvPyw) Then
    shell.Run """" & venvPyw & """ """ & appPy & """", 0, False
Else
    shell.Run """" & venvPy & """ """ & appPy & """", 0, False
End If
