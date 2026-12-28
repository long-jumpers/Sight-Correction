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
    Dim rc
    On Error Resume Next
    rc = shell.Run("cmd /c python -c ""import sys"" >nul 2>nul", 0, True)
    If Err.Number = 0 And rc = 0 Then
        FindBasePython = "python"
        Exit Function
    End If
    Err.Clear
    rc = shell.Run("cmd /c py -3 -c ""import sys"" >nul 2>nul", 0, True)
    If Err.Number = 0 And rc = 0 Then
        FindBasePython = "py -3"
        Exit Function
    End If
    FindBasePython = ""
End Function

shell.CurrentDirectory = baseDir

If Not fso.FileExists(appPy) Then
    MsgBox "integrated_app.py was not found.", vbCritical, "Sight-Correction"
    WScript.Quit 1
End If

' Fast path: venv and requirements stamp are ready -> launch pythonw directly with no console
If fso.FileExists(venvPyw) And FilesMatch(reqFile, stampFile) Then
    shell.Run """" & venvPyw & """ """ & appPy & """", 0, False
    WScript.Quit 0
End If

Dim needCreate, basePy, setupRc
needCreate = False
If Not fso.FileExists(venvPy) Then
    needCreate = True
Else
    setupRc = shell.Run("cmd /c """ & venvPy & """ -c ""import sys"" >nul 2>nul", 0, True)
    If setupRc <> 0 Then
        On Error Resume Next
        fso.DeleteFolder venvDir, True
        On Error GoTo 0
        needCreate = True
    End If
End If

If needCreate Then
    basePy = FindBasePython()
    If basePy = "" Then
        MsgBox "Python 3.10+ was not found. Install Python and add it to PATH.", vbCritical, "Sight-Correction"
        WScript.Quit 1
    End If
    setupRc = shell.Run("cmd /c " & basePy & " -m venv """ & venvDir & """ && """ & venvPy & """ -m pip install --upgrade pip && """ & venvPy & """ -m pip install -r """ & reqFile & """ && copy /y """ & reqFile & """ """ & stampFile & """ >nul", 1, True)
    If setupRc <> 0 Then
        MsgBox "Failed to set up the virtual environment or install dependencies.", vbCritical, "Sight-Correction"
        WScript.Quit 1
    End If
ElseIf Not FilesMatch(reqFile, stampFile) Then
    setupRc = shell.Run("cmd /c """ & venvPy & """ -m pip install -r """ & reqFile & """ && """ & venvPy & """ -c ""import cv2, numpy, webview, requests"" && copy /y """ & reqFile & """ """ & stampFile & """ >nul", 1, True)
    If setupRc <> 0 Then
        MsgBox "Failed to update dependencies from requirements.txt.", vbCritical, "Sight-Correction"
        WScript.Quit 1
    End If
End If

If fso.FileExists(venvPyw) Then
    shell.Run """" & venvPyw & """ """ & appPy & """", 0, False
Else
    shell.Run """" & venvPy & """ """ & appPy & """", 0, False
End If
