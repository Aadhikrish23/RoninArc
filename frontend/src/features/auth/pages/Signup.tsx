import { Button, Checkbox, FormControl, FormLabel, Input, InputGroup, Link, useToast } from "@chakra-ui/react";
import { useRef, useState } from "react";
import { Link as RouterLink, useNavigate } from "../../../shared/runtime/router";
import authApi from "../api/authApi";
// import { deleteCurrentUser } from "../utils/auth";
import PasswordHint from "../components/PasswordHint";
import EmailHint from "../components/EmailHint";
import { isValidEmail, matchRule, passwordRules, MIN_PASSWORD_LENGTH } from "../utils/passwordRules";
import { useAuth } from "../context/AuthContext";
import { getErrorMessage } from "../../../shared/utils/error";

function Signup() {
  const [show, setShow] = useState<boolean>(false);
  const [displayName, setDisplayName] = useState<string>("");
  const [email, setEmail] = useState<string>("");
  const [emailLeft, setEmailLeft] = useState(false);
  const [password, setPassword] = useState<string>("");
  const [confirmpassword, setConfirmPassword] = useState<string>("");
  const [saveme, setSaveme] = useState<boolean>(false);
  const [passwordLeft, setPasswordLeft] = useState(false);
  const [confirmLeft, setConfirmLeft] = useState(false);
  const [loading, setLoading] = useState<boolean>(false);

  const navigate = useNavigate();
  const toast = useToast();
  const { login } = useAuth();

  function handleClick() {
    setShow(!show);
  }

  function handleSaveme() {
    setSaveme(!saveme);
  }
  // Enter and a click in the same moment both see loading=false; a ref stops the second request
  // (it came back "already exists" for the account the first one had just made).
  const submitting = useRef(false);
  const handlesubmit = async () => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      setLoading(true);

      const name = displayName.trim();
      const pass = password; // as typed: passwords are not trimmed
      const confirm = confirmpassword;
      const mail = email.trim();

      if (!name || !mail || !pass) {
        throw new Error("Enter your name, email and a password.");
      }
      if (!isValidEmail(mail)) {
        throw new Error("Enter a valid email address. You sign in with it.");
      }
      if (pass.length < MIN_PASSWORD_LENGTH) {
        throw new Error("Use a password of at least 8 characters.");
      }
      if (pass !== confirm) {
        throw new Error("Password and Confirm password must be the same");
      }

      const datas = await authApi.userSignup(name, mail, pass);

      // Clear old user data
      // deleteCurrentUser();
      login(datas.userdata, datas.accessToken, datas.refreshToken, saveme);

      toast({
        title: "Signup successful",
        description: "Your RoninArc account has been created.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });

      // Go to login page
      navigate("/");
    } catch (error: unknown) {
  toast({
    title: "Signup failed",
    description: getErrorMessage(error),
    status: "error",
    duration: 7000,
    isClosable: true,
  });
} finally {
      submitting.current = false;
      setLoading(false);
    }
  };

  // A hint appearing as a field loses focus would push these away from under the pointer.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();

  return (
    <>
      <h1>Start your journey</h1>

      {/* Enter in any field submits. */}
      <div className="auth-form" onKeyDown={(e) => { if (e.key === "Enter" && !loading && (e.target as HTMLElement).tagName !== "BUTTON") handlesubmit(); }}>
        <FormControl>
          <FormLabel>Name</FormLabel>
          <Input
            placeholder="What should RoninArc call you?"
            autoComplete="nickname"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </FormControl>

        <FormControl>
          <FormLabel>
            Email <span>(you sign in with it)</span>
          </FormLabel>
          <Input
            type="email"
            placeholder="you@example.com"
            autoComplete="email"
            value={email}
            onBlur={() => setEmailLeft(true)}
            onChange={(e) => setEmail(e.target.value)}
          />
          <EmailHint email={email} left={emailLeft} />
        </FormControl>

        <div className="auth-pair">
          <FormControl>
            <FormLabel>Password</FormLabel>
            <InputGroup>
              <Input
                className="has-eye"
                type={show ? "text" : "password"}
                placeholder="Enter your password"
                autoComplete="new-password"
                value={password}
                onBlur={() => setPasswordLeft(true)}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button
                  variant="unstyled"
                  className="auth-eye"
                  aria-label={show ? "Hide password" : "Show password"}
                  aria-pressed={show}
                  onClick={handleClick}
                >
                  {show ? "Hide" : "Show"}
                </Button>
            </InputGroup>
            <PasswordHint label="Password rules" value={password} left={passwordLeft} rules={passwordRules(password)} />
          </FormControl>

          <FormControl>
            <FormLabel>Confirm password</FormLabel>
            <Input
              type={show ? "text" : "password"}
              placeholder="Confirm your password"
              autoComplete="new-password"
              value={confirmpassword}
              onBlur={() => setConfirmLeft(true)}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
            <PasswordHint label="Confirm password" value={confirmpassword} left={confirmLeft} rules={[{ ...matchRule(password, confirmpassword), label: "Passwords do not match" }]} />
          </FormControl>
        </div>

        <div className="auth-row" onMouseDown={keepFocus}>
          <Checkbox colorScheme="purple" checked={saveme} onChange={handleSaveme}>
            Remember me
          </Checkbox>
        </div>

        <Button variant="unstyled" className="auth-go" onMouseDown={keepFocus} onClick={handlesubmit} isLoading={loading} loadingText="Creating account...">
          Create account
        </Button>
      </div>

      <p className="auth-swap" onMouseDown={keepFocus}>
        Already have an account?{" "}
        <Link as={RouterLink} to="/login" className="auth-link">
          Log in
        </Link>
      </p>
    </>
  );
}

export default Signup;
